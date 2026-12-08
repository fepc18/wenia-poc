import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { generateSampleCsv, MAX_FILE_BYTES, neutralizeFormula } from '../domain/csv';
import { DEMO_COMPANIES, type Batch, type DemoUser } from '../domain/types';
import type { StateCounts } from '../domain/criteria';
import { config } from '../infrastructure/config';
import { db, ensureBuckets, queueUrl, s3, sqs, tx } from '../infrastructure/clients';
import * as repo from '../infrastructure/repo';
import { accounts } from '../infrastructure/sims-client';
import { beginIdempotent, forgetIdempotent, rememberResult } from '../infrastructure/idempotency';
import { AppError } from './errors';

/** Mensaje "objeto creado en cuarentena" (en AWS: evento de S3 que dispara el escaneo de GuardDuty). */
export interface BatchUploadedMessage {
  batchId: string;
  runId: number;
  key: string;
}

async function requireActiveRun(runId: number) {
  const run = await repo.getRun(db(), runId);
  if (!run) throw new AppError('NOT_FOUND', 'Corrida no encontrada');
  if (run.status !== 'ACTIVE') throw new AppError('CONFLICT', 'La corrida ya terminó');
  return run;
}

/**
 * Guarda el archivo en el bucket de cuarentena, registra el lote y avisa al escáner.
 * En AWS el navegador sube con una URL prefirmada (solo PUT, 15 min) y S3 dispara el escaneo;
 * en la PoC el portal sube por el usuario porque el doble de S3 no es alcanzable desde el navegador.
 */
export async function uploadBatch(
  runId: number,
  user: DemoUser,
  content: Buffer,
  opts: { label?: string; company?: string; idempotencyKey?: string | null } = {},
): Promise<Batch> {
  if (content.byteLength === 0) throw new AppError('VALIDATION', 'El archivo está vacío');
  if (content.byteLength > MAX_FILE_BYTES) throw new AppError('TOO_LARGE', 'El archivo supera 10 MB');
  await requireActiveRun(runId);
  const id = randomUUID();
  const key = `runs/${runId}/batches/${id}.csv`;
  const n = await repo.countBatches(db(), runId);
  await ensureBuckets();
  await s3().send(new PutObjectCommand({ Bucket: config.s3QuarantineBucket, Key: key, Body: content, ContentType: 'text/csv' }));
  const batch = await repo.insertBatch(db(), {
    id,
    runId,
    company: opts.company ?? DEMO_COMPANIES[0],
    label: opts.label ?? `L-${n + 1}`,
    fileKey: key,
    createdBy: user,
    idempotencyKey: opts.idempotencyKey ?? null,
  });
  const msg: BatchUploadedMessage = { batchId: id, runId, key };
  await sqs().send(new SendMessageCommand({ QueueUrl: await queueUrl(config.sqsScanQueue), MessageBody: JSON.stringify(msg) }));
  return batch;
}

/**
 * Envuelve una creación de lotes con Idempotency-Key (Redis `SET NX` + índice único en la base).
 * Repetir la misma solicitud devuelve los mismos lotes sin crear otros.
 */
export async function withBatchIdempotency(runId: number, key: string | null, fn: (key: string | null) => Promise<Batch[]>): Promise<Batch[]> {
  if (!key) return fn(null);
  const scope = `run-${runId}-batches`;
  const check = await beginIdempotent<string[]>(scope, key);
  if (check.kind === 'done') {
    const list = await Promise.all(check.result.map((id) => repo.getBatch(db(), id)));
    return list.filter((b): b is NonNullable<typeof b> => b !== null);
  }
  if (check.kind === 'in_progress') throw new AppError('CONFLICT', 'Ya hay una solicitud en curso con la misma Idempotency-Key');
  try {
    const batches = await fn(key);
    await rememberResult(scope, key, batches.map((b) => b.id));
    return batches;
  } catch (e) {
    await forgetIdempotent(scope, key).catch(() => undefined);
    throw e;
  }
}

/**
 * Genera N lotes de ejemplo con el tamaño del perfil de la corrida, uno por empresa (EMP-1, EMP-2, ...),
 * para que se vea el reparto del carril masivo entre empresas (S11).
 */
export async function generateBatches(
  runId: number,
  user: DemoUser,
  opts: { count: number; invalidRows: number; rows?: number; eicar?: boolean; idempotencyKey?: string | null },
): Promise<Batch[]> {
  const run = await requireActiveRun(runId);
  const size = opts.rows ?? run.timeProfile.rowsPerBatch;
  if (opts.count < 1 || opts.count > 4) throw new AppError('VALIDATION', 'Se pueden generar entre 1 y 4 lotes a la vez');
  if (size < 1 || size > 50_000) throw new AppError('VALIDATION', 'Cada lote debe tener entre 1 y 50.000 filas');
  const existing = await repo.countBatches(db(), runId);
  const out: Batch[] = [];
  for (let i = 0; i < opts.count; i++) {
    const label = `L-${existing + i + 1}`;
    const csv = generateSampleCsv({
      rows: size,
      invalidRows: opts.invalidRows,
      amount: run.timeProfile.amountPerRow,
      seed: run.seed * 100 + existing + i,
      prefix: `R${runId}${label.replace('-', '')}`,
      eicar: opts.eicar,
    });
    const company = DEMO_COMPANIES[(existing + i) % DEMO_COMPANIES.length]!;
    // Solo el primer lote guarda la clave en la base; Redis cubre la solicitud completa.
    out.push(await uploadBatch(runId, user, Buffer.from(csv, 'utf8'), { label, company, idempotencyKey: i === 0 ? opts.idempotencyKey : null }));
  }
  return out;
}

/** Maker-checker y paso a ejecución. En modo APPROVAL reserva todo al aprobar. */
export async function approveBatch(batchId: string, user: DemoUser): Promise<{ ready: number; rejectedNoFunds: number }> {
  const batch = await repo.getBatch(db(), batchId);
  if (!batch) throw new AppError('NOT_FOUND', 'Lote no encontrado');
  if (batch.createdBy === user) throw new AppError('FORBIDDEN', 'El aprobador debe ser distinto del preparador');
  if (batch.status !== 'PENDING_APPROVAL') throw new AppError('CONFLICT', `El lote está en ${batch.status} y no se puede aprobar`);
  const run = await requireActiveRun(batch.runId);

  const approved = await tx(async (c) => {
    if (!(await repo.setBatchStatus(c, batchId, ['PENDING_APPROVAL'], 'EXECUTING', { approved_by: user }))) return false;
    await repo.insertBatchEvent(c, run.id, batchId, 'batch.approved', { batchId, company: batch.company, approvedBy: user });
    return true;
  });
  if (!approved) throw new AppError('CONFLICT', 'Otro usuario aprobó o canceló el lote');
  await repo.markRunStarted(db(), run.id);

  if (run.fundsMode === 'JIT') {
    // JIT: no se toca Accounts al aprobar. (Risk queda fuera de alcance: la orden pasa directo a READY.)
    return { ready: await repo.approveInstructions(db(), batchId), rejectedNoFunds: 0 };
  }

  // Reserva al aprobar (E1): reservar todo ahora; lo que no alcance queda REJECTED_NO_FUNDS.
  const items = await repo.listInstructionsForReservation(db(), batchId);
  let ready = 0;
  let rejected = 0;
  for (let i = 0; i < items.length; i += 1000) {
    const chunk = items.slice(i, i + 1000);
    const res = await accounts.reserveBatch(chunk.map((c) => ({ ref: c.id, amount: c.amount })));
    await repo.bulkSetState(db(), res.reserved, 'PENDING_APPROVAL', 'READY', 'RESERVED', 'reserva al aprobar');
    await repo.bulkSetState(db(), res.rejected, 'PENDING_APPROVAL', 'REJECTED_NO_FUNDS', null, 'sin fondos al aprobar');
    ready += res.reserved.length;
    rejected += res.rejected.length;
  }
  return { ready, rejectedNoFunds: rejected };
}

/** Cancela lo que no ha salido (antes de SENDING). Libera reservas hechas al aprobar. */
export async function cancelBatch(batchId: string, user: DemoUser): Promise<{ cancelled: number }> {
  const batch = await repo.getBatch(db(), batchId);
  if (!batch) throw new AppError('NOT_FOUND', 'Lote no encontrado');
  void user; // en producción: autorización por rol y registro en Audit
  if (!['PENDING_APPROVAL', 'EXECUTING'].includes(batch.status)) {
    throw new AppError('CONFLICT', `El lote está en ${batch.status} y no se puede cancelar`);
  }
  const cancelled = await repo.cancelInstructions(db(), batchId);
  await Promise.all(cancelled.filter((c) => c.debitState === 'RESERVED').map((c) => accounts.release(c.id).catch(() => undefined)));
  await repo.setBatchStatus(db(), batchId, ['PENDING_APPROVAL', 'EXECUTING'], 'CANCELLED');
  return { cancelled: cancelled.length };
}

export interface BatchDetail {
  batch: Batch;
  errors: { row: number; reason: string }[];
  counts: StateCounts;
  availableBalance: number | null;
  exceedsBalance: boolean;
  /** Hay un reporte de errores por fila en el bucket de resultados. */
  errorsFileAvailable: boolean;
}

export async function batchDetail(batchId: string): Promise<BatchDetail> {
  const batch = await repo.getBatch(db(), batchId);
  if (!batch) throw new AppError('NOT_FOUND', 'Lote no encontrado');
  const [errors, counts, acc] = await Promise.all([
    repo.listRowErrors(db(), batchId),
    repo.stateCounts(db(), { batchId }),
    accounts.metrics().catch(() => null),
  ]);
  const available = acc ? acc.available : null;
  const { resultsKey, ...rest } = batch;
  return {
    batch: rest,
    errors: errors.map((e) => ({ row: e.row, reason: neutralizeFormula(e.reason) })),
    counts,
    availableBalance: available,
    exceedsBalance: available !== null && batch.status === 'PENDING_APPROVAL' && batch.amountTotal > available,
    errorsFileAvailable: resultsKey !== null,
  };
}

/** Reporte de errores por fila desde el bucket de resultados (en AWS: URL prefirmada de descarga). */
export async function batchErrorsFile(batchId: string): Promise<{ filename: string; body: string }> {
  const batch = await repo.getBatch(db(), batchId);
  if (!batch) throw new AppError('NOT_FOUND', 'Lote no encontrado');
  if (!batch.resultsKey) throw new AppError('NOT_FOUND', 'El lote no tiene reporte de errores');
  const obj = await s3().send(new GetObjectCommand({ Bucket: config.s3ResultsBucket, Key: batch.resultsKey }));
  return { filename: `errores-${batch.label}.csv`, body: (await obj.Body?.transformToString('utf8')) ?? '' };
}
