import { describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { ProviderGateway } from '../src/gateway';

// Redis caído: toda llamada falla y el Gateway usa la cuota local por pod.
const downRedis = (() => ({ pocAcquire: () => Promise.reject(new Error('redis caído')), defineCommand: () => undefined })) as unknown as () => Redis;

function makeGateway(now: { t: number }, calls: string[]) {
  return new ProviderGateway({
    slotTtlMs: 5_000,
    slotMaxWaitMs: 0,
    maxReplicas: 2,
    redis: downRedis,
    now: () => now.t,
    createPayment: async (p, ref) => {
      calls.push(`${p}:${ref}`);
      return 'ACK';
    },
    queryPayment: async () => true,
  });
}

describe('ProviderGateway', () => {
  it('resuelve la ruta por cobertura: A si cubre, si no B; sin cobertura responde SIN_COBERTURA', async () => {
    const gw = makeGateway({ t: 1_000 }, []);
    const a = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', bankCode: '0001' });
    const b = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', bankCode: '0051' });
    const none = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', bankCode: '9999' });
    expect('slot' in a && a.slot.provider).toBe('A');
    expect('slot' in b && b.slot.provider).toBe('B');
    expect('error' in none && none.error.code).toBe('SIN_COBERTURA');
  });

  it('submit con un cupo vencido responde SLOT_EXPIRED sin llamar al proveedor', async () => {
    const now = { t: 1_000 };
    const calls: string[] = [];
    const gw = makeGateway(now, calls);
    const r = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', provider: 'A' });
    if (!('slot' in r)) throw new Error('sin cupo');
    now.t += 5_001;
    expect(await gw.submit(r.slot.slotId, 'orden-1', 100, 'bulk')).toBe('SLOT_EXPIRED');
    expect(calls).toEqual([]);
    expect(gw.metrics().slotsExpired).toBe(1);
  });

  it('un cupo se usa una sola vez', async () => {
    const calls: string[] = [];
    const gw = makeGateway({ t: 1_000 }, calls);
    const r = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', provider: 'A' });
    if (!('slot' in r)) throw new Error('sin cupo');
    expect(await gw.submit(r.slot.slotId, 'orden-1', 100, 'bulk')).toBe('ACK');
    expect(await gw.submit(r.slot.slotId, 'orden-1', 100, 'bulk')).toBe('SLOT_EXPIRED');
    expect(calls).toEqual(['A:orden-1']);
  });

  it('sin Redis concede con la cuota local y en 1 s nunca supera cupo ÷ réplicas', async () => {
    const now = { t: 10_000 };
    const gw = makeGateway(now, []);
    let granted = 0;
    for (let ms = 0; ms < 1_000; ms++) {
      now.t = 10_000 + ms;
      const r = await gw.requestSendSlot({ runId: 1, lanes: 'PRIORITY', lane: 'priority', provider: 'B' });
      if ('slot' in r) granted++;
    }
    // B: 25 rps de contrato, 2 réplicas → ≤ 11,25 por pod con el margen del 90 %.
    expect(granted).toBeLessThanOrEqual(12);
    expect(granted).toBeGreaterThan(5);
    expect(gw.metrics().redisAvailable).toBe(false);
    expect(gw.metrics().fallbackGrants).toBe(granted);
  });

  it('declara capacidades: A idempotente, B no', () => {
    const gw = makeGateway({ t: 0 }, []);
    expect(gw.capabilities().A.idempotent).toBe(true);
    expect(gw.capabilities().B.idempotent).toBe(false);
  });
});
