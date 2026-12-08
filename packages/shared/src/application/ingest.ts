import { randomUUID } from 'node:crypto';
import { GetObjectCommand, GetObjectTaggingCommand, PutObjectCommand, PutObjectTaggingCommand } from '@aws-sdk/client-s3';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { parse } from 'csv-parse/sync';
import { CSV_COLUMNS, MAX_ROWS, neutralizeFormula, validateRow, type ValidRow } from '../domain/csv';
import { COVERAGE_MATRIX, type CoverageMatrix } from '../domain/providers';
import { isPlainUtf8Text, scanContent, SCAN_TAG_KEY, type ScanStatus } from '../domain/scan';
import { config } from '../infrastructure/config';
import { db, ensureBuckets, queueUrl, s3, sqs, tx } from '../infrastructure/clients';
import { gateway } from '../infrastructure/gateway-client';
import { log } from '../infrastructure/log';
import * as repo from '../infrastructure/repo';
import type { BatchUploadedMessage } from './batches';

export interface IngestResult {
  batchId: string;
  skipped?: string;
  total?: number;
  valid?: number;
  invalid?: number;
  ms?: number;
}

async function readObject(bucket: string, key: string): Promise<Buffer> {
  const obj = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = await obj.Body?.transformToByteArray();
  return Buffer.from(bytes ?? new Uint8Array());
}

async function scanTag(key: string): Promise<ScanStatus | null> {
  const t = await s3().send(new GetObjectTaggingCommand({ Bucket: config.s3QuarantineBucket, Key: key }));
  const v = t.TagSet?.find((x) => x.Key === SCAN_TAG_KEY)?.Value;
  return v === 'NO_THREATS_FOUND' || v === 'THREATS_FOUND' ? v : null;
}

/**
 * Doble de GuardDuty Malware Protection for S3 (S10): escanea el objeto en cuarentena, lo etiqueta y,
 * si está limpio, publica el aviso en la cola de archivos limpios. Si hay amenaza, rechaza el lote completo.
 */
export async function scanUploadedFile(msg: BatchUploadedMessage): Promise<{ batchId: string; status: ScanStatus | 'skipped' }> {
  const batch = await repo.getBatch(db(), msg.batchId);
  if (!batch || batch.status !== 'UPLOADED') return { batchId: msg.batchId, status: 'skipped' };
  const content = await readObject(config.s3QuarantineBucket, msg.key);
  const status = scanContent(content);
  await s3().send(
    new PutObjectTaggingCommand({ Bucket: config.s3QuarantineBucket, Key: msg.key, Tagging: { TagSet: [{ Key: SCAN_TAG_KEY, Value: status }] } }),
  );
  if (status === 'THREATS_FOUND') {
    await tx(async (c) => {
      await repo.insertRowErrors(c, batch.id, [{ row: 0, reason: 'ARCHIVO_INFECTADO: el escaneo antimalware encontró una amenaza; el lote se rechaza completo' }]);
      await repo.setBatchStatus(c, batch.id, ['UPLOADED'], 'REJECTED');
      await repo.insertBatchEvent(c, batch.runId, batch.id, 'batch.rejected', { batchId: batch.id, reason: 'ARCHIVO_INFECTADO' });
    });
    log('warn', 'alerta a seguridad: archivo con amenaza', { batchId: batch.id, key: msg.key });
    return { batchId: batch.id, status };
  }
  await sqs().send(new SendMessageCommand({ QueueUrl: await queueUrl(config.sqsQueue), MessageBody: JSON.stringify(msg) }));
  return { batchId: batch.id, status };
}

async function coverageFromGateway(): Promise<CoverageMatrix> {
  try {
    return await gateway.coverage();
  } catch (e) {
    // La matriz vive en el Gateway; sin él no se puede validar cobertura.
    log('warn', 'no se pudo leer la cobertura del Gateway', { error: (e as Error).message });
    throw e;
  }
}

/**
 * Batch Ingestor: valida el CSV fila por fila e inserta las órdenes válidas en bloques de 1.000.
 * Solo lee objetos que el escaneo etiquetó como limpios (en AWS lo impone la política del bucket).
 * Todo en una transacción: si falla, el mensaje vuelve a la cola sin dejar datos a medias.
 */
export async function ingestBatch(msg: BatchUploadedMessage): Promise<IngestResult> {
  const t0 = Date.now();
  const batch = await repo.getBatch(db(), msg.batchId);
  if (!batch) return { batchId: msg.batchId, skipped: 'lote inexistente' };
  if (batch.status !== 'UPLOADED' && batch.status !== 'VALIDATING') {
    return { batchId: msg.batchId, skipped: `lote ya procesado (${batch.status})` };
  }
  if ((await scanTag(msg.key)) !== 'NO_THREATS_FOUND') {
    return { batchId: batch.id, skipped: 'el objeto no está etiquetado como limpio' };
  }
  await repo.setBatchStatus(db(), batch.id, ['UPLOADED'], 'VALIDATING');

  const fail = async (reason: string): Promise<IngestResult> => {
    await tx(async (c) => {
      await repo.insertRowErrors(c, batch.id, [{ row: 0, reason }]);
      await repo.setBatchStatus(c, batch.id, ['VALIDATING'], 'FAILED');
    });
    return { batchId: batch.id, skipped: reason };
  };

  const content = await readObject(config.s3QuarantineBucket, msg.key);
  if (!isPlainUtf8Text(content)) return fail('ARCHIVO_INVALIDO: solo se acepta CSV de texto plano en UTF-8');

  let records: Record<string, string>[];
  try {
    records = parse(content.toString('utf8'), { columns: true, skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
  } catch (e) {
    return fail(`CSV ilegible: ${(e as Error).message.slice(0, 200)}`);
  }

  const header = records.length > 0 ? Object.keys(records[0]!) : [];
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  if (records.length === 0) return fail('El archivo no tiene filas');
  if (missing.length > 0) return fail(`Faltan columnas: ${missing.join(', ')}`);
  if (records.length > MAX_ROWS) return fail(`El archivo tiene ${records.length} filas; el máximo es ${MAX_ROWS}`);

  const coverage = await coverageFromGateway().catch(() => COVERAGE_MATRIX);
  const seen = new Set<string>();
  const valid: (ValidRow & { id: string })[] = [];
  const errors: { row: number; reason: string }[] = [];
  records.forEach((rec, i) => {
    const r = validateRow(rec, seen, coverage);
    // Fila 1 = encabezado; la primera fila de datos es la 2, como la ve el usuario en una hoja de cálculo.
    if (r.ok) valid.push({ ...r.row, id: randomUUID() });
    else errors.push({ row: i + 2, reason: r.reason });
  });
  const amount = valid.reduce((s, r) => s + r.amount, 0);

  // Reporte de errores por fila en el bucket de resultados, con fórmulas neutralizadas.
  let resultsKey: string | null = null;
  if (errors.length > 0) {
    await ensureBuckets();
    resultsKey = `runs/${batch.runId}/batches/${batch.id}/errores.csv`;
    const csv = ['fila,motivo', ...errors.map((e) => `${e.row},"${neutralizeFormula(e.reason).replaceAll('"', '""')}"`)].join('\n') + '\n';
    await s3().send(new PutObjectCommand({ Bucket: config.s3ResultsBucket, Key: resultsKey, Body: csv, ContentType: 'text/csv' }));
  }

  await tx(async (c) => {
    await repo.insertInstructions(c, batch.runId, batch.id, batch.company, coverage.version, valid);
    await repo.insertRowErrors(c, batch.id, errors);
    await repo.setBatchSummary(c, batch.id, { total: records.length, valid: valid.length, invalid: errors.length, amount, resultsKey });
    await repo.insertBatchEvent(c, batch.runId, batch.id, 'batch.validated', { batchId: batch.id, company: batch.company, valid: valid.length, invalid: errors.length, amount });
  });
  return { batchId: batch.id, total: records.length, valid: valid.length, invalid: errors.length, ms: Date.now() - t0 };
}
