import { isValidLanes } from './validation';
import { ProviderGateway } from './gateway';
import { config, redis } from '@poc/shared/infrastructure';
import { serve, type Handler } from '@poc/shared/infrastructure/http-server';
import type { ProviderId } from '@poc/shared/domain';

/**
 * Provider Gateway de la PoC (en el diseño: servicio Elixir compartido con Transfers, namespace `provider-gateway`).
 * Un solo proceso: los cupos de envío viven en memoria. Con varias réplicas irían en Redis con TTL.
 */
const gw = new ProviderGateway({
  slotTtlMs: config.slotTtlMs,
  slotMaxWaitMs: config.slotMaxWaitMs,
  maxReplicas: config.gatewayMaxReplicas,
  redis,
});

const isProvider = (v: unknown): v is ProviderId => v === 'A' || v === 'B';
const isLane = (v: unknown): v is 'priority' | 'bulk' => v === 'priority' || v === 'bulk';

const handler: Handler = async ({ method, path, query, body }) => {
  if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
  if (method === 'GET' && path === '/metrics') return { status: 200, body: gw.metrics() };
  if (method === 'GET' && path === '/capabilities') return { status: 200, body: gw.capabilities() };
  if (method === 'GET' && path === '/coverage') return { status: 200, body: gw.coverageMatrix() };
  if (method === 'POST' && path === '/admin/reset') {
    gw.reset();
    return { status: 204 };
  }
  if (method === 'POST' && path === '/slots') {
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b.runId !== 'number' || !isValidLanes(b.lanes) || !isLane(b.lane)) throw new Error('runId, lanes y lane son obligatorios');
    if (b.provider !== undefined && !isProvider(b.provider)) throw new Error('provider inválido');
    if (b.bankCode !== undefined && (typeof b.bankCode !== 'string' || !/^[0-9]{4}$/.test(b.bankCode))) throw new Error('bankCode inválido');
    const r = await gw.requestSendSlot({
      runId: b.runId,
      lanes: b.lanes,
      lane: b.lane,
      bankCode: b.bankCode as string | undefined,
      provider: b.provider as ProviderId | undefined,
    });
    if ('slot' in r) return { status: 200, body: r };
    if ('retryAfterMs' in r) return { status: 429, body: r };
    return { status: 422, body: r };
  }
  if (method === 'POST' && path === '/submit') {
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b.slotId !== 'string' || typeof b.orderId !== 'string' || b.orderId.length > 64 || typeof b.amount !== 'number') {
      throw new Error('slotId, orderId y amount son obligatorios');
    }
    const channel = b.channel === 'individual' ? 'individual' : 'bulk';
    return { status: 200, body: { outcome: await gw.submit(b.slotId, b.orderId, b.amount, channel) } };
  }
  if (method === 'GET' && path === '/status') {
    const runId = Number(query.get('runId'));
    const lanes = query.get('lanes');
    const provider = query.get('provider');
    const ref = query.get('ref');
    if (!Number.isInteger(runId) || !isValidLanes(lanes) || !isProvider(provider) || !ref) throw new Error('runId, lanes, provider y ref son obligatorios');
    return { status: 200, body: { found: await gw.getStatus(runId, lanes, provider, ref) } };
  }
  return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'ruta no encontrada' } } };
};

serve(Number.parseInt(process.env.PORT ?? '4010', 10), 'provider-gateway', handler);
