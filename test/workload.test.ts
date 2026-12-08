import { describe, expect, it } from 'vitest';
import { COVERAGE, MAX_AMOUNT, MIN_AMOUNT, generateOrders, totalAmount } from '../src/domain';

describe('generateOrders', () => {
  it('es determinista por semilla', () => {
    expect(generateOrders(42, 2, 500)).toEqual(generateOrders(42, 2, 500));
    expect(generateOrders(42, 2, 500)).not.toEqual(generateOrders(7, 2, 500));
  });

  it('reparte ~65 % hacia A y respeta la cobertura y los montos', () => {
    const orders = generateOrders(1, 2, 5_000);
    const shareA = orders.filter((o) => o.provider === 'A').length / orders.length;
    expect(shareA).toBeGreaterThan(0.62);
    expect(shareA).toBeLessThan(0.68);
    for (const o of orders) {
      expect(COVERAGE[o.provider]).toContain(o.bankCode);
      expect(o.amount).toBeGreaterThanOrEqual(MIN_AMOUNT);
      expect(o.amount).toBeLessThanOrEqual(MAX_AMOUNT);
    }
    expect(new Set(orders.map((o) => o.id)).size).toBe(orders.length);
    expect(totalAmount(orders)).toBe(orders.reduce((s, o) => s + o.amount, 0));
  });
});
