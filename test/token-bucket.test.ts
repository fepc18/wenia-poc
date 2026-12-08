import { describe, expect, it } from 'vitest';
import { CONTRACT_RPS, LIMITER, PROVIDERS, takeToken, type BucketState } from '../src/domain';

describe('limitador', () => {
  it('tasa + capacidad deja al menos 10 % de margen sobre el contrato', () => {
    for (const p of PROVIDERS) expect(LIMITER[p].ratePerSec + LIMITER[p].capacity).toBeLessThanOrEqual(0.9 * CONTRACT_RPS[p]);
  });

  it.each(PROVIDERS)('con demanda infinita nunca concede más de tasa + capacidad en un segundo (%s)', (p) => {
    const { ratePerSec, capacity } = LIMITER[p];
    let state: BucketState | undefined;
    const grantsPerSecond = new Map<number, number>();
    // Pide un token cada milisegundo durante 10 s.
    for (let t = 0; t < 10_000; t++) {
      const r = takeToken(state, t, ratePerSec, capacity);
      state = r.state;
      if (r.waitMs === 0) grantsPerSecond.set(Math.floor(t / 1000), (grantsPerSecond.get(Math.floor(t / 1000)) ?? 0) + 1);
    }
    expect(Math.max(...grantsPerSecond.values())).toBeLessThanOrEqual(ratePerSec + capacity);
    // Y sostiene la tasa (no se queda corto).
    expect(grantsPerSecond.get(5)).toBeGreaterThanOrEqual(ratePerSec - 1);
  });

  it('informa cuánto esperar cuando no hay token', () => {
    const r = takeToken({ tokens: 0, ts: 0 }, 0, 20, 2);
    expect(r.waitMs).toBe(50);
  });
});
