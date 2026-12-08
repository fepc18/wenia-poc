import { randomUUID } from 'node:crypto';
import { percentile, type IndividualSummary, type Run } from '@poc/shared/domain';
import { individualKey } from '@poc/shared/application';
import { db, gateway, log, redis, repo } from '@poc/shared/infrastructure';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Tráfico individual de Transfers hacia A por el carril prioritario, a través del Provider Gateway
 * (Transfers comparte el Gateway y su cupo). Mide la espera por cupo: desde la llegada hasta obtener el cupo de envío.
 */
class TrafficGenerator {
  private stopped = false;
  private waits: number[] = [];
  private pending = 0;

  constructor(private readonly run: Run) {}

  stop(): void {
    this.stopped = true;
  }

  start(): void {
    void this.arrivals();
    void this.publisher();
    log('info', 'tráfico individual iniciado', { run: this.run.id });
  }

  private rateAt(elapsedMs: number): number {
    const p = this.run.timeProfile;
    const inSpike = elapsedMs >= p.spikeStartMs && elapsedMs < p.spikeStartMs + p.spikeDurationMs;
    return inSpike ? p.individualSpikeRps : p.individualBaseRps;
  }

  private async arrivals(): Promise<void> {
    const started = this.run.startedAt ? Date.parse(this.run.startedAt) : Date.now();
    while (!this.stopped) {
      const tick = Date.now();
      const rate = this.rateAt(tick - started);
      // Llegadas repartidas dentro del segundo.
      for (let i = 0; i < rate; i++) {
        setTimeout(() => void this.onePayment(), Math.floor((i * 1000) / rate));
      }
      await sleep(Math.max(0, 1000 - (Date.now() - tick)));
    }
  }

  private async onePayment(): Promise<void> {
    if (this.stopped) return;
    this.pending++;
    try {
      const { slot, waitedMs } = await gateway.requestSendSlot({ runId: this.run.id, lanes: this.run.lanesMode, lane: 'priority', provider: 'A' });
      this.waits.push(waitedMs);
      await gateway.submit(slot.slotId, `IND-${randomUUID()}`, 50_000, 'individual');
    } catch (e) {
      log('warn', 'pago individual falló', { error: (e as Error).message });
    } finally {
      this.pending--;
    }
  }

  private summary(): IndividualSummary {
    return {
      count: this.waits.length,
      p50Ms: percentile(this.waits, 50),
      p95Ms: percentile(this.waits, 95),
      maxMs: this.waits.reduce((m, w) => Math.max(m, w), 0),
      pending: this.pending,
    };
  }

  private async publisher(): Promise<void> {
    while (!this.stopped) {
      await redis().set(individualKey(this.run.id), JSON.stringify(this.summary()), 'EX', 86_400).catch(() => undefined);
      await sleep(2000);
    }
    await redis().set(individualKey(this.run.id), JSON.stringify(this.summary()), 'EX', 86_400).catch(() => undefined);
  }
}

export async function runTransfersTraffic(signal: AbortSignal): Promise<void> {
  log('info', 'generador de tráfico individual listo');
  let gen: { runId: number; g: TrafficGenerator } | null = null;
  while (!signal.aborted) {
    try {
      const run = await repo.getActiveRun(db());
      const shouldRun = run && run.individualTraffic && run.startedAt;
      if (gen && (!shouldRun || run.id !== gen.runId)) {
        gen.g.stop();
        gen = null;
      }
      if (shouldRun && !gen) {
        const g = new TrafficGenerator(run);
        g.start();
        gen = { runId: run.id, g };
      }
    } catch (e) {
      log('error', 'error en el generador individual', { error: (e as Error).message });
    }
    await sleep(1000);
  }
  gen?.g.stop();
}
