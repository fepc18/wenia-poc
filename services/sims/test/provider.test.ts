import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderSim } from '../src/provider';

const base = { limit: 3, pTransient: 0, pLost: 0, lostDelayMs: 0, minLatencyMs: 0, maxLatencyMs: 0 };

describe('ProviderSim', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('A es idempotente: la misma clave no crea un segundo pago', async () => {
    const a = new ProviderSim({ ...base, name: 'A', idempotent: true });
    a.reset(1, 0);
    expect((await a.create('r1', 'r1', 'bulk')).status).toBe(201);
    expect((await a.create('r1', 'r1', 'bulk')).status).toBe(200);
    expect(a.metrics()).toMatchObject({ payments: 1, duplicates: 0 });
  });

  it('B no es idempotente: reenviar crea un duplicado', async () => {
    const b = new ProviderSim({ ...base, name: 'B', idempotent: false });
    b.reset(1, 0);
    await b.create('r1', 'r1', 'bulk');
    await b.create('r1', 'r1', 'bulk');
    expect(b.metrics().duplicates).toBe(1);
  });

  it('responde 429 por encima del cupo del segundo y lo registra', async () => {
    vi.setSystemTime(new Date('2026-12-06T10:00:00.100Z'));
    const b = new ProviderSim({ ...base, name: 'B', idempotent: false });
    b.reset(1, 0);
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await b.create(`r${i}`, undefined, 'bulk')).status);
    expect(codes).toEqual([201, 201, 201, 429]);
    expect(b.metrics()).toMatchObject({ maxRps: 4, rejected429: 1 });
  });

  it('B solo muestra el pago después del retraso de estado', async () => {
    vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
    const b = new ProviderSim({ ...base, limit: 100, name: 'B', idempotent: false });
    b.reset(1, 30_000);
    await b.create('r1', undefined, 'bulk');
    expect((await b.query('r1')).status).toBe(404);
    vi.setSystemTime(new Date('2026-12-06T10:00:31Z'));
    expect((await b.query('r1')).status).toBe(200);
  });
});
