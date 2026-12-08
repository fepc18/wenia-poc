import type { GatewayMetrics } from '../domain/criteria';
import type { CoverageMatrix, ProviderCapabilities } from '../domain/providers';
import type { ProviderOutcome } from '../domain/state-machine';
import type { LanesMode, ProviderId } from '../domain/types';
import { config } from './config';
import { call } from './sims-client';
import type { Lane } from './limiter';

/** Cupo de envío concedido por el Gateway: vida corta (~5 s) y atado a un proveedor y un carril. */
export interface SendSlot {
  slotId: string;
  provider: ProviderId;
  lane: Lane;
  expiresAt: number;
  coverageVersion: string;
}

export interface SlotRequest {
  runId: number;
  lanes: LanesMode;
  lane: Lane;
  /** Banco del beneficiario: el Gateway resuelve la ruta por cobertura. */
  bankCode?: string;
  /** Ruta fija: desde el primer intento de envío la orden no cambia de proveedor. */
  provider?: ProviderId;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Cliente del puerto único del Provider Gateway: `request_send_slot`, `submit`, `get_status`,
 * `capabilities` y la matriz de cobertura. Disbursements y Transfers no leen Redis ni llaman a los proveedores.
 */
export const gateway = {
  /** request_send_slot: espera hasta obtener un cupo. Devuelve el cupo y los ms esperados. */
  async requestSendSlot(req: SlotRequest): Promise<{ slot: SendSlot; waitedMs: number }> {
    const start = Date.now();
    for (;;) {
      const r = await call<{ slot?: SendSlot; retryAfterMs?: number; error?: { code: string; message: string } }>(
        'POST',
        `${config.gatewayUrl}/slots`,
        req,
        config.slotMaxWaitMs + 3_000,
      );
      if (r.status === 200 && r.body.slot) return { slot: r.body.slot, waitedMs: Date.now() - start };
      if (r.status === 429) {
        await sleep(Math.max(1, r.body.retryAfterMs ?? 10));
        continue;
      }
      throw new Error(`gateway slots: ${r.status} ${r.body.error?.code ?? ''}`);
    }
  },

  /** submit: el Gateway llama al proveedor del cupo, o responde SLOT_EXPIRED sin llamarlo. */
  async submit(slotId: string, orderId: string, amount: number, channel: 'bulk' | 'individual'): Promise<ProviderOutcome> {
    const r = await call<{ outcome?: ProviderOutcome }>(
      'POST',
      `${config.gatewayUrl}/submit`,
      { slotId, orderId, amount, channel },
      config.providerTimeoutMs + 3_000,
    );
    if (r.status !== 200 || !r.body.outcome) throw new Error(`gateway submit: ${r.status}`);
    return r.body.outcome;
  },

  /** get_status: consulta al proveedor por el carril prioritario (las consultas cuentan en el cupo). */
  async getStatus(runId: number, lanes: LanesMode, provider: ProviderId, ref: string): Promise<boolean | 'ERROR'> {
    try {
      const qs = new URLSearchParams({ runId: String(runId), lanes, provider, ref });
      const r = await call<{ found?: boolean | 'ERROR' }>('GET', `${config.gatewayUrl}/status?${qs}`, undefined, config.slotMaxWaitMs + config.providerTimeoutMs + 3_000);
      if (r.status !== 200 || r.body.found === undefined) return 'ERROR';
      return r.body.found;
    } catch {
      return 'ERROR';
    }
  },

  async capabilities(): Promise<Record<ProviderId, ProviderCapabilities>> {
    const r = await call<Record<ProviderId, ProviderCapabilities>>('GET', `${config.gatewayUrl}/capabilities`);
    if (r.status !== 200) throw new Error(`gateway capabilities: ${r.status}`);
    return r.body;
  },

  async coverage(): Promise<CoverageMatrix> {
    const r = await call<CoverageMatrix>('GET', `${config.gatewayUrl}/coverage`);
    if (r.status !== 200) throw new Error(`gateway coverage: ${r.status}`);
    return r.body;
  },

  async reset(): Promise<void> {
    const r = await call('POST', `${config.gatewayUrl}/admin/reset`, {});
    if (r.status >= 300) throw new Error(`gateway reset: ${r.status}`);
  },

  async metrics(): Promise<GatewayMetrics> {
    const r = await call<GatewayMetrics>('GET', `${config.gatewayUrl}/metrics`);
    if (r.status !== 200) throw new Error(`gateway metrics: ${r.status}`);
    return r.body;
  },
};
