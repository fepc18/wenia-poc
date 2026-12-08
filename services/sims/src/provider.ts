import { mulberry32 } from '@poc/shared/domain';
import type { ProviderId, ProviderMetrics } from '@poc/shared/domain';
import { sleep, type Handler } from './http';

export interface ProviderSimOptions {
  name: ProviderId;
  limit: number; // rps contractual (creación + consultas)
  idempotent: boolean;
  pTransient: number; // error explícito, el pago NO se crea
  pLost: number; // el pago se crea pero la respuesta no llega a tiempo
  lostDelayMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
}

/**
 * Doble de proveedor bancario. A: idempotente y estado inmediato. B: sin idempotencia y
 * estado consultable solo después de `statusLagMs`. Rechaza con 429 lo que supere el cupo.
 */
export class ProviderSim {
  private rnd = mulberry32(1);
  private statusLagMs = 0;
  private seq = 0;
  private byKey = new Map<string, number>();
  private createdAt = new Map<string, number[]>(); // client_ref -> instantes de creación
  private second = 0;
  private callsThisSecond = 0;
  private series: { t: number; calls: number }[] = [];
  private m = { calls: 0, creates: 0, queries: 0, rejected429: 0, transient: 0, lost: 0, maxRps: 0, individualCalls: 0 };

  constructor(private readonly o: ProviderSimOptions) {}

  reset(seed: number, statusLagMs: number): void {
    this.rnd = mulberry32(seed);
    this.statusLagMs = statusLagMs;
    this.seq = 0;
    this.byKey.clear();
    this.createdAt.clear();
    this.second = 0;
    this.callsThisSecond = 0;
    this.series = [];
    this.m = { calls: 0, creates: 0, queries: 0, rejected429: 0, transient: 0, lost: 0, maxRps: 0, individualCalls: 0 };
  }

  /** Cuenta la llamada en su segundo de reloj. Devuelve false si supera el cupo. */
  private admit(): boolean {
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    if (sec !== this.second) {
      if (this.second !== 0) {
        this.series.push({ t: this.second * 1000, calls: this.callsThisSecond });
        // Segundos sin llamadas también cuentan en la serie.
        for (let s = this.second + 1; s < sec && s - this.second < 5; s++) this.series.push({ t: s * 1000, calls: 0 });
        if (this.series.length > 900) this.series.splice(0, this.series.length - 900);
      }
      this.second = sec;
      this.callsThisSecond = 0;
    }
    this.callsThisSecond++;
    this.m.calls++;
    this.m.maxRps = Math.max(this.m.maxRps, this.callsThisSecond);
    if (this.callsThisSecond > this.o.limit) {
      this.m.rejected429++;
      return false;
    }
    return true;
  }

  private latency(): number {
    return this.o.minLatencyMs + this.rnd() * (this.o.maxLatencyMs - this.o.minLatencyMs);
  }

  async create(clientRef: string, idempotencyKey: string | undefined, channel: string): Promise<{ status: number; body: unknown }> {
    if (!this.admit()) return { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'cupo excedido' } } };
    if (channel === 'individual') this.m.individualCalls++;
    await sleep(this.latency());
    if (this.o.idempotent && idempotencyKey) {
      const existing = this.byKey.get(idempotencyKey);
      if (existing !== undefined) return { status: 200, body: { id: existing, status: 'RECEIVED', replay: true } };
    }
    const x = this.rnd();
    if (x < this.o.pTransient) {
      this.m.transient++;
      return { status: 503, body: { error: { code: 'TEMPORARILY_UNAVAILABLE', message: 'intente de nuevo' } } };
    }
    this.seq++;
    const id = this.seq;
    this.m.creates++;
    const list = this.createdAt.get(clientRef) ?? [];
    list.push(Date.now());
    this.createdAt.set(clientRef, list);
    if (this.o.idempotent && idempotencyKey) this.byKey.set(idempotencyKey, id);
    if (x < this.o.pTransient + this.o.pLost) {
      // El pago existe, pero la respuesta llega después del timeout del cliente.
      this.m.lost++;
      await sleep(this.o.lostDelayMs);
    }
    return { status: 201, body: { id, status: 'RECEIVED' } };
  }

  async query(clientRef: string): Promise<{ status: number; body: unknown }> {
    if (!this.admit()) return { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'cupo excedido' } } };
    this.m.queries++;
    await sleep(this.latency());
    const now = Date.now();
    const visible = (this.createdAt.get(clientRef) ?? []).some((t) => t + this.statusLagMs <= now);
    return visible
      ? { status: 200, body: { client_ref: clientRef, status: 'RECEIVED' } }
      : { status: 404, body: { error: { code: 'NOT_FOUND', message: 'pago no encontrado' } } };
  }

  metrics(): ProviderMetrics {
    let payments = 0;
    let duplicates = 0;
    for (const list of this.createdAt.values()) {
      payments += list.length;
      if (list.length > 1) duplicates += list.length - 1;
    }
    const current = this.second ? [{ t: this.second * 1000, calls: this.callsThisSecond }] : [];
    return {
      name: this.o.name,
      limit: this.o.limit,
      ...this.m,
      payments,
      duplicates,
      series: [...this.series.slice(-299), ...current],
    };
  }
}

export function providerHandler(sim: ProviderSim): Handler {
  return async ({ method, path, query, body, headers }) => {
    if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
    if (method === 'GET' && path === '/metrics') return { status: 200, body: sim.metrics() };
    if (method === 'POST' && path === '/admin/reset') {
      const b = (body ?? {}) as Record<string, unknown>;
      const seed = typeof b.seed === 'number' ? b.seed : 1;
      const lag = typeof b.statusLagMs === 'number' && b.statusLagMs >= 0 ? b.statusLagMs : 0;
      sim.reset(seed, lag);
      return { status: 204 };
    }
    if (method === 'POST' && path === '/payments') {
      const b = (body ?? {}) as Record<string, unknown>;
      const ref = b.client_ref;
      if (typeof ref !== 'string' || ref.length === 0 || ref.length > 64) throw new Error('client_ref inválida');
      const key = headers['idempotency-key'];
      return sim.create(ref, typeof key === 'string' ? key : undefined, typeof b.channel === 'string' ? b.channel : 'bulk');
    }
    if (method === 'GET' && path === '/payments') {
      const ref = query.get('client_ref');
      if (!ref) throw new Error('client_ref requerido');
      return sim.query(ref);
    }
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'ruta no encontrada' } } };
  };
}
