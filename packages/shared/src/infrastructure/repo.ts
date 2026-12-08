import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type {
  Batch,
  BatchStatus,
  DebitState,
  Instruction,
  InstructionState,
  ProviderId,
  Run,
  RunStrategy,
  TimeProfile,
  PresetId,
} from '../domain/types';
import type { CompanyProgress, StateCounts } from '../domain/criteria';
import type { ValidRow } from '../domain/csv';
import { outboxEventFor } from '../domain/state-machine';
import { db, tx, type Conn, type Q } from './clients';

// Repositorio sobre MySQL 8.0 (Aurora MySQL 3 en el diseño). Sin RETURNING ni CTE de escritura:
// las transiciones usan UPDATE con bloqueo optimista por estado y escriben evento y outbox en la misma transacción.

type Row = RowDataPacket & Record<string, unknown>;

async function rows<T>(q: Q, sql: string, params: unknown[] = []): Promise<T[]> {
  const [r] = await q.query<Row[]>(sql, params);
  return r as unknown as T[];
}

async function exec(q: Q, sql: string, params: unknown[] = []): Promise<number> {
  const [r] = await q.query<ResultSetHeader>(sql, params);
  return r.affectedRows;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

// ---------- Corridas ----------

interface RunRow {
  id: number;
  preset: PresetId;
  funds_mode: Run['fundsMode'];
  lanes_mode: Run['lanesMode'];
  uncertain_policy: Run['uncertainPolicy'];
  time_profile: unknown;
  balance_ratio: number;
  initial_balance: number;
  seed: number;
  individual_traffic: number;
  status: Run['status'];
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  results: unknown;
}

function toRun(r: RunRow): Run {
  return {
    id: r.id,
    preset: r.preset,
    fundsMode: r.funds_mode,
    lanesMode: r.lanes_mode,
    uncertainPolicy: r.uncertain_policy,
    timeProfile: json<TimeProfile>(r.time_profile),
    balanceRatio: Number(r.balance_ratio),
    initialBalance: Number(r.initial_balance),
    seed: r.seed,
    individualTraffic: Boolean(r.individual_traffic),
    status: r.status,
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    createdAt: r.created_at.toISOString(),
  };
}

export interface NewRun extends RunStrategy {
  preset: PresetId;
  timeProfile: TimeProfile;
  balanceRatio: number;
  initialBalance: number;
  seed: number;
  individualTraffic: boolean;
}

export async function insertRun(q: Q, n: NewRun): Promise<Run> {
  const [r] = await q.query<ResultSetHeader>(
    `INSERT INTO runs (preset, funds_mode, lanes_mode, uncertain_policy, time_profile, balance_ratio, initial_balance, seed, individual_traffic)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [n.preset, n.fundsMode, n.lanesMode, n.uncertainPolicy, JSON.stringify(n.timeProfile), n.balanceRatio, n.initialBalance, n.seed, n.individualTraffic ? 1 : 0],
  );
  const run = await getRun(q, r.insertId);
  if (!run) throw new Error('No se pudo leer la corrida creada');
  return run;
}

export async function listRuns(q: Q): Promise<(Run & { results: unknown })[]> {
  const list = await rows<RunRow>(q, 'SELECT * FROM runs ORDER BY id DESC LIMIT 50');
  return list.map((r) => ({ ...toRun(r), results: r.results === null ? null : json(r.results) }));
}

export async function getRun(q: Q, id: number): Promise<(Run & { results: unknown }) | null> {
  const [r] = await rows<RunRow>(q, 'SELECT * FROM runs WHERE id = ?', [id]);
  return r ? { ...toRun(r), results: r.results === null ? null : json(r.results) } : null;
}

export async function getActiveRun(q: Q): Promise<Run | null> {
  const [r] = await rows<RunRow>(q, `SELECT * FROM runs WHERE status = 'ACTIVE' LIMIT 1`);
  return r ? toRun(r) : null;
}

export async function markRunStarted(q: Q, id: number): Promise<void> {
  await exec(q, 'UPDATE runs SET started_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND started_at IS NULL', [id]);
}

export async function finishRun(q: Q, id: number, results: unknown): Promise<boolean> {
  const n = await exec(q, `UPDATE runs SET status = 'FINISHED', finished_at = CURRENT_TIMESTAMP(3), results = ? WHERE id = ? AND status = 'ACTIVE'`, [
    JSON.stringify(results),
    id,
  ]);
  return n > 0;
}

// ---------- Lotes ----------

interface BatchRow {
  id: string;
  run_id: number;
  company: string;
  label: string;
  file_key: string;
  status: BatchStatus;
  created_by: string;
  approved_by: string | null;
  rows_total: number;
  rows_valid: number;
  rows_invalid: number;
  amount_total: number;
  results_key: string | null;
  created_at: Date;
  approved_at: Date | null;
  completed_at: Date | null;
}

function toBatch(r: BatchRow): Batch & { resultsKey: string | null } {
  return {
    id: r.id,
    runId: r.run_id,
    company: r.company,
    label: r.label,
    fileKey: r.file_key,
    status: r.status,
    createdBy: r.created_by,
    approvedBy: r.approved_by,
    rowsTotal: r.rows_total,
    rowsValid: r.rows_valid,
    rowsInvalid: r.rows_invalid,
    amountTotal: Number(r.amount_total),
    resultsKey: r.results_key,
    createdAt: r.created_at.toISOString(),
    approvedAt: iso(r.approved_at),
    completedAt: iso(r.completed_at),
  };
}

export async function insertBatch(
  q: Q,
  b: { id: string; runId: number; company: string; label: string; fileKey: string; createdBy: string; idempotencyKey?: string | null },
): Promise<Batch> {
  await exec(q, `INSERT INTO batches (id, run_id, company, label, file_key, status, created_by, idempotency_key) VALUES (?,?,?,?,?,'UPLOADED',?,?)`, [
    b.id,
    b.runId,
    b.company,
    b.label,
    b.fileKey,
    b.createdBy,
    b.idempotencyKey ?? null,
  ]);
  const batch = await getBatch(q, b.id);
  if (!batch) throw new Error('No se pudo leer el lote creado');
  return batch;
}

export async function findBatchByIdempotencyKey(q: Q, runId: number, key: string): Promise<Batch | null> {
  const [r] = await rows<BatchRow>(q, 'SELECT * FROM batches WHERE run_id = ? AND idempotency_key = ?', [runId, key]);
  return r ? toBatch(r) : null;
}

export async function countBatches(q: Q, runId: number): Promise<number> {
  const [r] = await rows<{ n: number }>(q, 'SELECT COUNT(*) AS n FROM batches WHERE run_id = ?', [runId]);
  return Number(r?.n ?? 0);
}

export async function listBatches(q: Q, runId: number): Promise<Batch[]> {
  return (await rows<BatchRow>(q, 'SELECT * FROM batches WHERE run_id = ? ORDER BY created_at, label', [runId])).map(toBatch);
}

export async function getBatch(q: Q, id: string): Promise<(Batch & { resultsKey: string | null }) | null> {
  const [r] = await rows<BatchRow>(q, 'SELECT * FROM batches WHERE id = ?', [id]);
  return r ? toBatch(r) : null;
}

export async function setBatchStatus(q: Q, id: string, from: BatchStatus[], to: BatchStatus, extra: { approved_by?: string } = {}): Promise<boolean> {
  const n = await exec(
    q,
    `UPDATE batches SET status = ?,
       approved_by = COALESCE(?, approved_by),
       approved_at = CASE WHEN ? = 'EXECUTING' THEN CURRENT_TIMESTAMP(3) ELSE approved_at END,
       completed_at = CASE WHEN ? IN ('COMPLETED','CANCELLED','FAILED','REJECTED') THEN CURRENT_TIMESTAMP(3) ELSE completed_at END
     WHERE id = ? AND status IN (?)`,
    [to, extra.approved_by ?? null, to, to, id, from],
  );
  return n > 0;
}

export async function setBatchSummary(q: Q, id: string, s: { total: number; valid: number; invalid: number; amount: number; resultsKey: string | null }): Promise<void> {
  await exec(
    q,
    `UPDATE batches SET rows_total = ?, rows_valid = ?, rows_invalid = ?, amount_total = ?, results_key = ?, status = 'PENDING_APPROVAL' WHERE id = ?`,
    [s.total, s.valid, s.invalid, s.amount, s.resultsKey, id],
  );
}

export async function insertRowErrors(q: Q, batchId: string, errors: { row: number; reason: string }[]): Promise<void> {
  for (let i = 0; i < errors.length; i += 1000) {
    const chunk = errors.slice(i, i + 1000);
    await exec(q, 'INSERT INTO row_errors (batch_id, row_num, reason) VALUES ?', [chunk.map((e) => [batchId, e.row, e.reason.slice(0, 500)])]);
  }
}

export async function listRowErrors(q: Q, batchId: string, limit = 200): Promise<{ row: number; reason: string }[]> {
  const list = await rows<{ row_num: number; reason: string }>(q, 'SELECT row_num, reason FROM row_errors WHERE batch_id = ? ORDER BY row_num LIMIT ?', [
    batchId,
    limit,
  ]);
  return list.map((r) => ({ row: r.row_num, reason: r.reason }));
}

const PENDING_SQL = `('PENDING_APPROVAL','READY','QUEUED','SENDING','UNCERTAIN')`;

/** Cierra los lotes en ejecución que ya no tienen órdenes pendientes. */
export async function completeFinishedBatches(q: Q): Promise<number> {
  return exec(
    q,
    `UPDATE batches b SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP(3)
     WHERE b.status = 'EXECUTING'
       AND NOT EXISTS (SELECT 1 FROM instructions i WHERE i.batch_id = b.id AND i.state IN ${PENDING_SQL})`,
  );
}

export async function openBatchesCount(q: Q, runId: number): Promise<number> {
  const [r] = await rows<{ n: number }>(
    q,
    `SELECT COUNT(*) AS n FROM batches WHERE run_id = ? AND status IN ('UPLOADED','VALIDATING','PENDING_APPROVAL','EXECUTING')`,
    [runId],
  );
  return Number(r?.n ?? 0);
}

// ---------- Outbox ----------

async function insertOutbox(q: Q, runId: number, events: { aggregateId: string; type: string; payload: unknown }[]): Promise<void> {
  if (events.length === 0) return;
  for (let i = 0; i < events.length; i += 1000) {
    const c = events.slice(i, i + 1000);
    await exec(q, 'INSERT INTO outbox (run_id, aggregate_id, event_type, payload) VALUES ?', [c.map((e) => [runId, e.aggregateId, e.type, JSON.stringify(e.payload)])]);
  }
}

/** Evento de lote (`batch.validated`, `batch.approved`, `batch.rejected`) en la transacción del llamador. */
export async function insertBatchEvent(q: Q, runId: number, batchId: string, type: string, payload: unknown): Promise<void> {
  await insertOutbox(q, runId, [{ aggregateId: batchId, type, payload }]);
}

export async function outboxCounts(q: Q, runId: number): Promise<Record<string, number>> {
  const list = await rows<{ event_type: string; n: number }>(q, 'SELECT event_type, COUNT(*) AS n FROM outbox WHERE run_id = ? GROUP BY event_type', [runId]);
  return Object.fromEntries(list.map((r) => [r.event_type, Number(r.n)]));
}

// ---------- Órdenes de pago ----------

export async function insertInstructions(
  q: Q,
  runId: number,
  batchId: string,
  company: string,
  coverageVersion: string,
  list: (ValidRow & { id: string })[],
): Promise<void> {
  for (let i = 0; i < list.length; i += 1000) {
    const c = list.slice(i, i + 1000);
    await exec(
      q,
      `INSERT INTO instructions (id, run_id, batch_id, company, client_ref, beneficiary, bank_code, provider, coverage_version, amount, state) VALUES ?`,
      [c.map((r) => [r.id, runId, batchId, company, r.clientRef, r.beneficiary, r.bankCode, r.provider, coverageVersion, r.amount, 'PENDING_APPROVAL'])],
    );
  }
}

interface InstructionRow {
  id: string;
  run_id: number;
  batch_id: string;
  company: string;
  client_ref: string;
  bank_code: string;
  provider: ProviderId;
  amount: number;
  state: InstructionState;
  debit_state: DebitState;
  attempts: number;
  uncertain_since: Date | null;
}

function toInstruction(r: InstructionRow): Instruction {
  return {
    id: r.id,
    runId: r.run_id,
    batchId: r.batch_id,
    company: r.company,
    clientRef: r.client_ref,
    bankCode: r.bank_code,
    provider: r.provider,
    amount: Number(r.amount),
    state: r.state,
    debitState: r.debit_state,
    attempts: r.attempts,
    uncertainSince: iso(r.uncertain_since),
  };
}

const COLS = 'id, run_id, batch_id, company, client_ref, bank_code, provider, amount, state, debit_state, attempts, uncertain_since';

/**
 * Transición con bloqueo optimista por estado. En la misma transacción se escriben el historial
 * y, si corresponde, el evento de outbox. Devuelve false si otro proceso ya movió la orden.
 */
export async function transition(
  _q: Q,
  id: string,
  from: InstructionState,
  to: InstructionState,
  opts: { debit?: DebitState; nextCheckInMs?: number | null; incAttempts?: boolean; detail?: string } = {},
): Promise<boolean> {
  return tx(async (c) => transitionIn(c, id, from, to, opts));
}

async function transitionIn(
  c: Conn,
  id: string,
  from: InstructionState,
  to: InstructionState,
  opts: { debit?: DebitState; nextCheckInMs?: number | null; incAttempts?: boolean; detail?: string },
): Promise<boolean> {
  const n = await exec(
    c,
    `UPDATE instructions SET state = ?,
       debit_state = COALESCE(?, debit_state),
       next_check_at = CASE WHEN ? IS NULL THEN NULL ELSE CURRENT_TIMESTAMP(3) + INTERVAL ? * 1000 MICROSECOND END,
       uncertain_since = CASE WHEN ? = 'UNCERTAIN' THEN COALESCE(uncertain_since, CURRENT_TIMESTAMP(3)) WHEN ? = 'SENDING' THEN uncertain_since ELSE NULL END,
       attempts = attempts + ?,
       version = version + 1, updated_at = CURRENT_TIMESTAMP(3)
     WHERE id = ? AND state = ?`,
    [to, opts.debit ?? null, opts.nextCheckInMs ?? null, opts.nextCheckInMs ?? 0, to, to, opts.incAttempts ? 1 : 0, id, from],
  );
  if (n === 0) return false;
  await exec(c, 'INSERT INTO instruction_events (instruction_id, from_state, to_state, detail) VALUES (?,?,?,?)', [id, from, to, opts.detail?.slice(0, 255) ?? null]);
  const type = from === to ? null : outboxEventFor(to);
  if (type) {
    const [r] = await rows<{ run_id: number; batch_id: string; company: string; amount: number; client_ref: string }>(
      c,
      'SELECT run_id, batch_id, company, amount, client_ref FROM instructions WHERE id = ?',
      [id],
    );
    if (r) {
      await insertOutbox(c, r.run_id, [
        { aggregateId: id, type, payload: { orderId: id, batchId: r.batch_id, company: r.company, clientRef: r.client_ref, amount: Number(r.amount), state: to } },
      ]);
    }
  }
  return true;
}

export async function setDebitState(q: Q, id: string, debit: DebitState): Promise<void> {
  await exec(q, 'UPDATE instructions SET debit_state = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [debit, id]);
}

/**
 * Reclama órdenes READY de un proveedor con `FOR UPDATE SKIP LOCKED` y las pasa a QUEUED.
 * Con `fair` reparte el cupo entre empresas en round-robin (S11): toma hasta `limit / empresas`
 * de cada una y las intercala. Sin `fair`, orden de llegada (reintentos primero).
 */
export async function claimReady(_q: Q, runId: number, provider: ProviderId, limit: number, fair = false): Promise<Instruction[]> {
  return tx(async (c) => {
    let picked: InstructionRow[] = [];
    if (fair) {
      const companies = await rows<{ company: string }>(
        c,
        `SELECT DISTINCT company FROM instructions WHERE run_id = ? AND provider = ? AND state = 'READY'`,
        [runId, provider],
      );
      const per = Math.max(1, Math.ceil(limit / Math.max(1, companies.length)));
      const lists: InstructionRow[][] = [];
      for (const { company } of companies) {
        lists.push(
          await rows<InstructionRow>(
            c,
            `SELECT ${COLS} FROM instructions
             WHERE run_id = ? AND provider = ? AND state = 'READY' AND company = ?
             ORDER BY attempts DESC, seq LIMIT ? FOR UPDATE SKIP LOCKED`,
            [runId, provider, company, per],
          ),
        );
      }
      // Intercala: una de cada empresa por vuelta.
      for (let i = 0; picked.length < limit && lists.some((l) => i < l.length); i++) {
        for (const l of lists) if (i < l.length && picked.length < limit) picked.push(l[i]!);
      }
    } else {
      picked = await rows<InstructionRow>(
        c,
        `SELECT ${COLS} FROM instructions WHERE run_id = ? AND provider = ? AND state = 'READY'
         ORDER BY attempts DESC, seq LIMIT ? FOR UPDATE SKIP LOCKED`,
        [runId, provider, limit],
      );
    }
    if (picked.length === 0) return [];
    await exec(c, `UPDATE instructions SET state = 'QUEUED', updated_at = CURRENT_TIMESTAMP(3) WHERE id IN (?) AND state = 'READY'`, [picked.map((r) => r.id)]);
    return picked.map((r) => toInstruction({ ...r, state: 'QUEUED' }));
  });
}

/** Reclama UNCERTAIN vencidos moviendo next_check_at como lease de 60 s. */
export async function claimUncertainDue(_q: Q, runId: number, provider: ProviderId, limit: number): Promise<Instruction[]> {
  return tx(async (c) => {
    const due = await rows<InstructionRow>(
      c,
      `SELECT ${COLS} FROM instructions
       WHERE run_id = ? AND provider = ? AND state = 'UNCERTAIN' AND next_check_at <= CURRENT_TIMESTAMP(3)
       ORDER BY next_check_at LIMIT ? FOR UPDATE SKIP LOCKED`,
      [runId, provider, limit],
    );
    if (due.length === 0) return [];
    await exec(c, `UPDATE instructions SET next_check_at = CURRENT_TIMESTAMP(3) + INTERVAL 60 SECOND, updated_at = CURRENT_TIMESTAMP(3) WHERE id IN (?)`, [
      due.map((r) => r.id),
    ]);
    return due.map(toInstruction);
  });
}

/** Recuperación al arrancar: QUEUED vuelve a READY y SENDING se trata como incierto (nunca como no enviado). */
export async function recoverAfterRestart(q: Q): Promise<{ requeued: number; uncertain: number }> {
  const requeued = await exec(q, `UPDATE instructions SET state = 'READY', updated_at = CURRENT_TIMESTAMP(3) WHERE state = 'QUEUED'`);
  const sending = await rows<{ id: string }>(q, `SELECT id FROM instructions WHERE state = 'SENDING'`);
  let uncertain = 0;
  for (const s of sending) {
    if (await transition(q, s.id, 'SENDING', 'UNCERTAIN', { nextCheckInMs: 0, detail: 'reinicio del dispatcher' })) uncertain++;
  }
  return { requeued, uncertain };
}

export async function approveInstructions(q: Q, batchId: string): Promise<number> {
  return exec(q, `UPDATE instructions SET state = 'READY', updated_at = CURRENT_TIMESTAMP(3) WHERE batch_id = ? AND state = 'PENDING_APPROVAL'`, [batchId]);
}

export async function listInstructionsForReservation(q: Q, batchId: string): Promise<{ id: string; amount: number }[]> {
  const list = await rows<{ id: string; amount: number }>(q, `SELECT id, amount FROM instructions WHERE batch_id = ? AND state = 'PENDING_APPROVAL' ORDER BY seq`, [
    batchId,
  ]);
  return list.map((r) => ({ id: r.id, amount: Number(r.amount) }));
}

/** Cambio de estado en bloque (reserva al aprobar, cancelación), con historial y outbox en la misma transacción. */
export async function bulkSetState(
  _q: Q,
  ids: string[],
  from: InstructionState | InstructionState[],
  to: InstructionState,
  debit: DebitState | null,
  detail: string,
): Promise<{ id: string; debitState: DebitState }[]> {
  const fromList = Array.isArray(from) ? from : [from];
  const out: { id: string; debitState: DebitState }[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    await tx(async (c) => {
      const locked = await rows<{ id: string; run_id: number; batch_id: string; company: string; amount: number; client_ref: string; state: InstructionState; debit_state: DebitState }>(
        c,
        `SELECT id, run_id, batch_id, company, amount, client_ref, state, debit_state FROM instructions WHERE id IN (?) AND state IN (?) FOR UPDATE`,
        [chunk, fromList],
      );
      if (locked.length === 0) return;
      await exec(
        c,
        `UPDATE instructions SET state = ?, debit_state = COALESCE(?, debit_state), version = version + 1, updated_at = CURRENT_TIMESTAMP(3) WHERE id IN (?)`,
        [to, debit, locked.map((r) => r.id)],
      );
      await exec(c, 'INSERT INTO instruction_events (instruction_id, from_state, to_state, detail) VALUES ?', [locked.map((r) => [r.id, r.state, to, detail])]);
      const type = outboxEventFor(to);
      if (type) {
        await insertOutbox(
          c,
          locked[0]!.run_id,
          locked.map((r) => ({
            aggregateId: r.id,
            type,
            payload: { orderId: r.id, batchId: r.batch_id, company: r.company, clientRef: r.client_ref, amount: Number(r.amount), state: to },
          })),
        );
      }
      out.push(...locked.map((r) => ({ id: r.id, debitState: r.debit_state })));
    });
  }
  return out;
}

/** Cancela lo que no ha salido (antes de SENDING). Devuelve las órdenes canceladas con su estado de débito. */
export async function cancelInstructions(q: Q, batchId: string): Promise<{ id: string; debitState: DebitState }[]> {
  const ids = (await rows<{ id: string }>(q, `SELECT id FROM instructions WHERE batch_id = ? AND state IN ('PENDING_APPROVAL','READY')`, [batchId])).map((r) => r.id);
  return bulkSetState(q, ids, ['PENDING_APPROVAL', 'READY'], 'CANCELLED', null, 'cancelación local antes de SENDING');
}

export async function stateCounts(q: Q, filter: { runId: number } | { batchId: string }): Promise<StateCounts> {
  const where = 'runId' in filter ? 'run_id = ?' : 'batch_id = ?';
  const value = 'runId' in filter ? filter.runId : filter.batchId;
  const list = await rows<{ provider: ProviderId; state: InstructionState; n: number }>(
    q,
    `SELECT provider, state, COUNT(*) AS n FROM instructions WHERE ${where} GROUP BY provider, state`,
    [value],
  );
  const out: StateCounts = { A: {}, B: {} };
  for (const r of list) out[r.provider][r.state] = Number(r.n);
  return out;
}

/** Avance por empresa: total, resueltas y momentos de la primera y la última resolución (S11). */
export async function companyProgress(q: Q, runId: number): Promise<CompanyProgress[]> {
  const list = await rows<{ company: string; total: number; resolved: number; first_at: Date | null; last_at: Date | null }>(
    q,
    `SELECT company, COUNT(*) AS total,
            SUM(CASE WHEN state IN ${PENDING_SQL} THEN 0 ELSE 1 END) AS resolved,
            MIN(CASE WHEN state IN ${PENDING_SQL} THEN NULL ELSE updated_at END) AS first_at,
            MAX(CASE WHEN state IN ${PENDING_SQL} THEN NULL ELSE updated_at END) AS last_at
     FROM instructions WHERE run_id = ? AND state <> 'CANCELLED' GROUP BY company ORDER BY company`,
    [runId],
  );
  return list.map((r) => ({
    company: r.company,
    total: Number(r.total),
    resolved: Number(r.resolved),
    firstResolvedAt: iso(r.first_at),
    lastResolvedAt: iso(r.last_at),
  }));
}

/** Momento en que la última orden masiva quedó resuelta (si no hay pendientes). */
export async function lastResolvedAt(q: Q, runId: number): Promise<string | null> {
  const [r] = await rows<{ pending: number; last: Date | null }>(
    q,
    `SELECT COALESCE(SUM(CASE WHEN state IN ${PENDING_SQL} THEN 1 ELSE 0 END), 0) AS pending, MAX(updated_at) AS last
     FROM instructions WHERE run_id = ?`,
    [runId],
  );
  if (!r || Number(r.pending) > 0 || !r.last) return null;
  return r.last.toISOString();
}

/** Para pruebas de salud. */
export async function ping(): Promise<void> {
  await db().query('SELECT 1');
}
