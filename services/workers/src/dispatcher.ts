import {
  decideAfterQuery,
  decideAfterSend,
  decideAfterSlotExpired,
  needsReservation,
  shouldEscalateToManualReview,
  type Decision,
  type DebitState,
  type Instruction,
  type InstructionState,
  type ProviderCapabilities,
  type ProviderId,
  type Run,
} from '@poc/shared/domain';
import { finishRunNow } from '@poc/shared/application';
import { accounts, config, db, gateway, log, repo, type SendSlot } from '@poc/shared/infrastructure';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Resultado de enviar con un cupo, reintentando con cupo nuevo si venció y la reserva tiene margen. */
type SendResult = { kind: 'outcome'; outcome: 'ACK' | 'TRANSIENT' | 'TIMEOUT' } | { kind: 'back_to_ready' };

/**
 * Execution Dispatcher de un proveedor para una corrida (figura A.5).
 * Por orden: `request_send_slot` al Gateway → reserva JIT en Accounts → `SENDING` persistido → `submit`.
 * El Dispatcher no conoce Redis ni los proveedores: solo el puerto del Gateway y sus capacidades.
 */
class ProviderEngine {
  private buffer: Instruction[] = [];
  private fetching: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly run: Run,
    private readonly provider: ProviderId,
    private readonly caps: ProviderCapabilities,
    private readonly workers: number,
  ) {}

  start(): void {
    for (let i = 0; i < this.workers; i++) void this.workerLoop(i);
    void this.uncertainLoop();
    log('info', 'motor iniciado', { run: this.run.id, provider: this.provider, workers: this.workers, idempotent: this.caps.idempotent });
  }

  stop(): void {
    this.stopped = true;
  }

  /** Con carriles (E3, E4) el reclamo reparte entre empresas (S11); en FIFO, orden de llegada. */
  private get fair(): boolean {
    return this.run.lanesMode === 'PRIORITY';
  }

  private async next(): Promise<Instruction | null> {
    if (this.buffer.length === 0) {
      if (!this.fetching) {
        this.fetching = repo
          .claimReady(db(), this.run.id, this.provider, this.workers * 2, this.fair)
          .then((rows) => {
            this.buffer.push(...rows);
          })
          .finally(() => {
            this.fetching = null;
          });
      }
      await this.fetching;
    }
    return this.buffer.shift() ?? null;
  }

  private async workerLoop(i: number): Promise<void> {
    await sleep(i * 5); // arranque escalonado
    while (!this.stopped) {
      try {
        const inst = await this.next();
        if (!inst) {
          await sleep(250);
          continue;
        }
        await this.send(inst);
      } catch (e) {
        log('error', 'error en worker del dispatcher', { provider: this.provider, error: (e as Error).message });
        await sleep(500);
      }
    }
  }

  /** Pide un cupo de envío. La ruta queda fija: la orden ya tiene proveedor y no cambia tras un intento. */
  private async slot(inst: Instruction): Promise<SendSlot> {
    const { slot } = await gateway.requestSendSlot({
      runId: this.run.id,
      lanes: this.run.lanesMode,
      lane: 'bulk',
      provider: this.provider,
      bankCode: inst.bankCode,
    });
    return slot;
  }

  /** Envía una orden reclamada (QUEUED). */
  private async send(inst: Instruction): Promise<void> {
    const run = this.run;
    const slot = await this.slot(inst);

    let debit: DebitState = inst.debitState;
    let reservedAt: number | null = null;
    if (needsReservation(run, debit)) {
      const r = await accounts.reserve(inst.id, inst.amount);
      if (r === 'INSUFFICIENT_FUNDS') {
        // Rechazo inmediato, sin reintento (S1). El cupo consumido no se devuelve.
        await repo.transition(db(), inst.id, 'QUEUED', 'REJECTED_NO_FUNDS', { detail: 'Accounts: fondos insuficientes' });
        return;
      }
      debit = 'RESERVED';
      reservedAt = Date.now();
    }

    // SENDING se persiste antes de llamar: si el proceso cae, al reiniciar se trata como incierto.
    const ok = await repo.transition(db(), inst.id, 'QUEUED', 'SENDING', { debit, incAttempts: true });
    if (!ok) {
      if (run.fundsMode === 'JIT' && debit === 'RESERVED' && inst.debitState !== 'RESERVED') await accounts.release(inst.id);
      return;
    }
    const res = await this.submitWithSlot(inst, slot, debit, reservedAt);
    if (res.kind === 'back_to_ready') return;
    const decision = decideAfterSend(run, this.caps, res.outcome, debit, run.timeProfile.bStatusLagMs);
    await this.apply(inst.id, 'SENDING', decision, debit, `proveedor: ${res.outcome}`);
  }

  /**
   * `submit` con el cupo. Si el Gateway responde SLOT_EXPIRED (no llamó al proveedor) y la reserva
   * tiene margen, pide otro cupo; si no, libera y vuelve a READY (S8, única transición hacia atrás).
   */
  private async submitWithSlot(inst: Instruction, first: SendSlot, debit: DebitState, reservedAt: number | null): Promise<SendResult> {
    let slot = first;
    for (;;) {
      const outcome = await gateway.submit(slot.slotId, inst.id, inst.amount, 'bulk');
      if (outcome !== 'SLOT_EXPIRED') return { kind: 'outcome', outcome };
      const remaining = reservedAt === null ? null : reservedAt + this.run.timeProfile.reservationTtlMs - Date.now();
      const d = decideAfterSlotExpired(this.run, debit, remaining, config.slotTtlMs);
      if (d.action === 'NEW_SLOT') {
        log('warn', 'cupo de envío vencido; se pide otro', { order: inst.id });
        slot = await this.slot(inst);
        continue;
      }
      let next = debit;
      if (d.debitAction === 'RELEASE') {
        await accounts.release(inst.id);
        next = 'RELEASED';
      }
      await repo.transition(db(), inst.id, 'SENDING', 'READY', { debit: next, detail: 'SLOT_EXPIRED: el Gateway no llamó al proveedor' });
      return { kind: 'back_to_ready' };
    }
  }

  private async apply(id: string, from: InstructionState, d: Decision, debit: DebitState, detail: string): Promise<void> {
    let next: DebitState = debit;
    if (d.debitAction === 'CONFIRM') {
      const c = await accounts.confirm(id);
      next = c === 'RESERVATION_EXPIRED' ? 'UNFUNDED' : 'DEBITED';
    } else if (d.debitAction === 'RELEASE') {
      await accounts.release(id);
      next = 'RELEASED';
    }
    await repo.transition(db(), id, from, d.next, { debit: next, nextCheckInMs: d.checkInMs ?? null, detail });
  }

  /** Uncertainty Resolver: idempotente → reenvía con la misma clave; no idempotente → consulta tras el retraso. */
  private async uncertainLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        const due = await repo.claimUncertainDue(db(), this.run.id, this.provider, 50);
        await Promise.all(due.map((inst) => this.resolveUncertain(inst)));
        await sleep(due.length > 0 ? 50 : 500);
      } catch (e) {
        log('error', 'error resolviendo inciertos', { provider: this.provider, error: (e as Error).message });
        await sleep(1000);
      }
    }
  }

  private async resolveUncertain(inst: Instruction): Promise<void> {
    const run = this.run;
    const since = inst.uncertainSince ? Date.parse(inst.uncertainSince) : null;
    if (shouldEscalateToManualReview(since, Date.now(), run.timeProfile.manualReviewAfterMs)) {
      // Sin evidencia en el plazo (48 h en el diseño): operaciones lo resuelve con la API interna (S12).
      await repo.transition(db(), inst.id, 'UNCERTAIN', 'MANUAL_REVIEW', { detail: 'plazo de incierto vencido sin evidencia' });
      return;
    }
    if (this.caps.idempotent) {
      // Reenviar con la misma Idempotency-Key es seguro.
      await this.resend(inst, 'reenvío con la misma clave');
      return;
    }
    // No idempotente: consultar antes de reenviar; nunca se reenruta a otro proveedor.
    const found = await gateway.getStatus(run.id, run.lanesMode, this.provider, inst.id);
    if (found === 'ERROR') {
      await repo.transition(db(), inst.id, 'UNCERTAIN', 'UNCERTAIN', { nextCheckInMs: 5_000, detail: 'consulta fallida' });
      return;
    }
    const d = decideAfterQuery(found, inst.debitState);
    if (d.next === 'SENDING') {
      await this.resend(inst, 'consulta: no existe');
      return;
    }
    await this.apply(inst.id, 'UNCERTAIN', d, inst.debitState, 'consulta: existe');
  }

  /** UNCERTAIN → SENDING con cupo de envío nuevo, misma referencia y sin nueva reserva. */
  private async resend(inst: Instruction, detail: string): Promise<void> {
    const slot = await this.slot(inst);
    if (!(await repo.transition(db(), inst.id, 'UNCERTAIN', 'SENDING', { incAttempts: true, detail }))) return;
    const res = await this.submitWithSlot(inst, slot, inst.debitState, null);
    if (res.kind === 'back_to_ready') return;
    const d = decideAfterSend(this.run, this.caps, res.outcome, inst.debitState, this.run.timeProfile.bStatusLagMs);
    await this.apply(inst.id, 'SENDING', d, inst.debitState, `${detail}: ${res.outcome}`);
  }
}

export async function runDispatcher(signal: AbortSignal): Promise<void> {
  const rec = await repo.recoverAfterRestart(db());
  log('info', 'dispatcher listo', rec);
  let engines: { runId: number; list: ProviderEngine[] } | null = null;

  while (!signal.aborted) {
    try {
      const run = await repo.getActiveRun(db());
      if (engines && (!run || run.id !== engines.runId)) {
        engines.list.forEach((e) => e.stop());
        engines = null;
      }
      if (run && !engines) {
        // Las capacidades vienen del Gateway: el Dispatcher no decide por el nombre del proveedor.
        const caps = await gateway.capabilities();
        const list = [
          new ProviderEngine(run, 'A', caps.A, config.dispatcherWorkersA),
          new ProviderEngine(run, 'B', caps.B, config.dispatcherWorkersB),
        ];
        list.forEach((e) => e.start());
        engines = { runId: run.id, list };
      }
      if (run) await closeIfDone(run);
    } catch (e) {
      log('error', 'error en el ciclo del dispatcher', { error: (e as Error).message });
    }
    await sleep(2000);
  }
  engines?.list.forEach((e) => e.stop());
}

/** Cierra lotes sin pendientes y, si la corrida ya no tiene trabajo, guarda el snapshot y la termina. */
async function closeIfDone(run: Run): Promise<void> {
  const closed = await repo.completeFinishedBatches(db());
  if (closed > 0) log('info', 'lotes completados', { run: run.id, closed });
  if (!run.startedAt) return;
  const open = await repo.openBatchesCount(db(), run.id);
  if (open > 0) return;
  const last = await repo.lastResolvedAt(db(), run.id);
  if (!last) return;
  // Margen para que el tráfico individual publique su último resumen.
  if (Date.now() - Date.parse(last) < 3_000) return;
  await finishRunNow(run.id);
  log('info', 'corrida terminada', { run: run.id });
}
