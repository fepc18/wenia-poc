import { randomUUID } from 'node:crypto';
import { CAPABILITIES, COVERAGE_MATRIX, routeBank, type CoverageMatrix, type GatewayMetrics, type LanesMode, type ProviderId, type ProviderOutcome } from '@poc/shared/domain';
import { LocalLimiter, providers, tryAcquire, type Lane, type SendSlot } from '@poc/shared/infrastructure';
import type { Redis } from 'ioredis';

export interface GatewayOptions {
  slotTtlMs: number;
  slotMaxWaitMs: number;
  maxReplicas: number;
  redis: () => Redis;
  /** Inyectables para pruebas. */
  createPayment?: (p: ProviderId, ref: string, amount: number, channel: 'bulk' | 'individual') => Promise<Exclude<ProviderOutcome, 'SLOT_EXPIRED'>>;
  queryPayment?: (p: ProviderId, ref: string) => Promise<boolean | 'ERROR'>;
  now?: () => number;
}

export type SlotResponse = { slot: SendSlot } | { retryAfterMs: number } | { error: { code: 'SIN_COBERTURA' | 'BAD_REQUEST'; message: string } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Provider Gateway: puerto único hacia los proveedores (sección 9 y figura A.2 del documento).
 * - Encapsula el limitador con carriles (Redis); si Redis no responde, usa la cuota local por pod.
 * - Resuelve la ruta por cobertura (A si cubre, si no B) y concede cupos de envío de vida corta.
 * - `submit` solo llama al proveedor con un cupo vigente; si venció responde SLOT_EXPIRED sin llamar.
 */
export class ProviderGateway {
  private local: LocalLimiter;
  private slots = new Map<string, SendSlot>();
  private coverage: CoverageMatrix = COVERAGE_MATRIX;
  private m = { slotsGranted: 0, slotsExpired: 0, submits: 0, statusQueries: 0, fallbackGrants: 0 };
  private redisOk = true;

  constructor(private readonly o: GatewayOptions) {
    this.local = new LocalLimiter(o.maxReplicas);
    setInterval(() => this.sweep(), 1000).unref();
  }

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  reset(): void {
    this.slots.clear();
    this.local.reset();
    this.m = { slotsGranted: 0, slotsExpired: 0, submits: 0, statusQueries: 0, fallbackGrants: 0 };
  }

  capabilities() {
    return CAPABILITIES;
  }

  coverageMatrix(): CoverageMatrix {
    return this.coverage;
  }

  /** Un token del carril: Redis si está disponible; si no, la cuota local (baja el ritmo, nunca lo sube). */
  private async token(runId: number, provider: ProviderId, lane: Lane, lanes: LanesMode): Promise<{ waitMs: number; fallback: boolean }> {
    try {
      const waitMs = await tryAcquire(this.o.redis(), runId, provider, lane, lanes);
      this.redisOk = true;
      return { waitMs, fallback: false };
    } catch {
      this.redisOk = false;
      return { waitMs: this.local.tryAcquire(runId, provider, lane, lanes, this.now()), fallback: true };
    }
  }

  /** Espera un token hasta `slotMaxWaitMs`; si no lo consigue, devuelve cuánto esperar antes de reintentar. */
  private async waitToken(runId: number, provider: ProviderId, lane: Lane, lanes: LanesMode): Promise<{ ok: true; fallback: boolean } | { ok: false; retryAfterMs: number }> {
    const deadline = this.now() + this.o.slotMaxWaitMs;
    for (;;) {
      const t = await this.token(runId, provider, lane, lanes);
      if (t.waitMs === 0) return { ok: true, fallback: t.fallback };
      if (this.now() + t.waitMs > deadline) return { ok: false, retryAfterMs: t.waitMs };
      await sleep(t.waitMs + Math.floor(Math.random() * 3));
    }
  }

  /** request_send_slot(carril): resuelve la ruta y concede un cupo de envío de vida corta. */
  async requestSendSlot(req: { runId: number; lanes: LanesMode; lane: Lane; bankCode?: string; provider?: ProviderId }): Promise<SlotResponse> {
    const provider = req.provider ?? (req.bankCode ? routeBank(req.bankCode, this.coverage) : null);
    if (!provider) {
      return { error: { code: 'SIN_COBERTURA', message: `Ningún proveedor cubre el banco ${req.bankCode ?? '(sin banco)'}` } };
    }
    const t = await this.waitToken(req.runId, provider, req.lane, req.lanes);
    if (!t.ok) return { retryAfterMs: t.retryAfterMs };
    const slot: SendSlot = {
      slotId: randomUUID(),
      provider,
      lane: req.lane,
      expiresAt: this.now() + this.o.slotTtlMs,
      coverageVersion: this.coverage.version,
    };
    this.slots.set(slot.slotId, slot);
    this.m.slotsGranted++;
    if (t.fallback) this.m.fallbackGrants++;
    return { slot };
  }

  /** submit(orden, cupo): llama al proveedor del cupo. Cupo vencido o desconocido → SLOT_EXPIRED sin llamar. */
  async submit(slotId: string, orderId: string, amount: number, channel: 'bulk' | 'individual'): Promise<ProviderOutcome> {
    const slot = this.slots.get(slotId);
    this.slots.delete(slotId); // un cupo se usa una sola vez
    if (!slot || slot.expiresAt <= this.now()) {
      // La cuota consumida no se devuelve: error conservador.
      this.m.slotsExpired++;
      return 'SLOT_EXPIRED';
    }
    this.m.submits++;
    const create = this.o.createPayment ?? ((p, ref, amt, ch) => providers.create(p, ref, amt, ch));
    // Idempotency-Key = id de la orden. A la respeta; B la ignora (no idempotente).
    return create(slot.provider, orderId, amount, channel);
  }

  /** get_status: consulta por el carril prioritario; la consulta también consume cupo del proveedor. */
  async getStatus(runId: number, lanes: LanesMode, provider: ProviderId, ref: string): Promise<boolean | 'ERROR'> {
    for (;;) {
      const t = await this.waitToken(runId, provider, 'priority', lanes);
      if (t.ok) break;
      await sleep(t.retryAfterMs);
    }
    this.m.statusQueries++;
    const query = this.o.queryPayment ?? ((p, r) => providers.exists(p, r));
    return query(provider, ref);
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, s] of this.slots) if (s.expiresAt + 60_000 < now) this.slots.delete(id);
  }

  metrics(): GatewayMetrics {
    return { ...this.m, redisAvailable: this.redisOk, slotTtlMs: this.o.slotTtlMs, coverageVersion: this.coverage.version };
  }
}
