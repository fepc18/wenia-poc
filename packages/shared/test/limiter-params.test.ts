import { describe, expect, it } from 'vitest';
import { limiterParams, localFallbackParams, PROVIDERS } from '../src/domain';

describe('limiterParams', () => {
  it.each(PROVIDERS)('proveedor %s: capacidad + tasa no supera el 90 %% del contrato', (p) => {
    for (const lanes of ['PRIORITY', 'FIFO'] as const) {
      const x = limiterParams(p, lanes);
      expect(x.globalCapacity + x.globalRate).toBeLessThanOrEqual(x.contractRps * 0.9);
    }
  });

  it('con carriles, el masivo de A queda en 70 % y el de B en 80 % del contrato', () => {
    expect(limiterParams('A', 'PRIORITY').bulkRate).toBe(70);
    expect(limiterParams('B', 'PRIORITY').bulkRate).toBe(20);
  });

  it('en FIFO no hay reserva prioritaria', () => {
    expect(limiterParams('A', 'FIFO').priorityReserve).toBe(0);
  });
});

describe('cuota local sin Redis (sección 7.2)', () => {
  it.each(PROVIDERS)('proveedor %s: con N réplicas, la suma de cuotas locales no supera la tasa con Redis', (p) => {
    for (const n of [1, 2, 4]) {
      const local = localFallbackParams(p, 'PRIORITY', n);
      const full = limiterParams(p, 'PRIORITY');
      expect(local.globalRate * n).toBeLessThanOrEqual(full.globalRate + 1e-9);
      expect((local.globalRate + local.globalCapacity) * n).toBeLessThanOrEqual(full.contractRps * 0.9);
    }
  });
});
