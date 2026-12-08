import { describe, expect, it } from 'vitest';
import { ProviderSim } from '../src/sims/provider';

describe('ProviderSim', () => {
  it('responde 429 por encima del cupo y registra el pico', () => {
    let now = 5_000;
    const p = new ProviderSim('B', 25, () => now);
    const results = Array.from({ length: 27 }, (_, i) => p.createPayment(`r${i}`));
    expect(results.filter((r) => r === 'RATE_LIMITED')).toHaveLength(2);
    now += 1_000;
    expect(p.createPayment('otra')).toBe('CREATED');
    expect(p.metrics()).toMatchObject({ maxRps: 27, rejected429: 2, payments: 26 });
  });

  it('detecta pagos duplicados por referencia', () => {
    const p = new ProviderSim('A', 100, () => 0);
    p.createPayment('r1');
    p.createPayment('r1');
    expect(p.metrics()).toMatchObject({ duplicates: 1, payments: 1 });
  });
});
