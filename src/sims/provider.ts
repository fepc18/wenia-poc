import type { ProviderId, ProviderMetrics } from '../domain';

/**
 * Doble de un proveedor bancario sano: cupo contractual por segundo (responde 429 si se excede),
 * registra el pico de rps y detecta pagos duplicados por referencia. No pierde respuestas ni
 * devuelve errores transitorios: el experimento aísla la estrategia de fondos.
 */
export class ProviderSim {
  private perSecond = new Map<number, number>();
  private payments = new Set<string>();
  private m = { calls: 0, duplicates: 0, rejected429: 0, maxRps: 0 };

  constructor(
    readonly name: ProviderId,
    readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  reset(): void {
    this.perSecond.clear();
    this.payments.clear();
    this.m = { calls: 0, duplicates: 0, rejected429: 0, maxRps: 0 };
  }

  createPayment(ref: string): 'CREATED' | 'RATE_LIMITED' {
    const sec = Math.floor(this.now() / 1000);
    const count = (this.perSecond.get(sec) ?? 0) + 1;
    this.perSecond.set(sec, count);
    this.m.calls++;
    this.m.maxRps = Math.max(this.m.maxRps, count);
    if (this.perSecond.size > 120) {
      for (const k of this.perSecond.keys()) if (k < sec - 60) this.perSecond.delete(k);
    }
    if (count > this.limit) {
      this.m.rejected429++;
      return 'RATE_LIMITED';
    }
    if (this.payments.has(ref)) this.m.duplicates++;
    this.payments.add(ref);
    return 'CREATED';
  }

  metrics(): ProviderMetrics {
    return { name: this.name, limit: this.limit, payments: this.payments.size, ...this.m };
  }
}
