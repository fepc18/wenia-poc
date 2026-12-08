import { SHARE_A } from './profiles';
import { mulberry32, randomInt } from './rng';
import type { PaymentOrder, ProviderId } from './types';

/** Matriz de cobertura simplificada: qué bancos atiende cada proveedor. */
export const COVERAGE: Record<ProviderId, readonly string[]> = {
  A: ['0001', '0002', '0007', '0013', '0019'],
  B: ['0051', '0052', '0060'],
};

export const MIN_AMOUNT = 50_000;
export const MAX_AMOUNT = 2_000_000;

/** Genera los lotes de la corrida: misma semilla, mismas órdenes y montos. */
export function generateOrders(seed: number, batches: number, rowsPerBatch: number): PaymentOrder[] {
  const rng = mulberry32(seed);
  const orders: PaymentOrder[] = [];
  for (let b = 1; b <= batches; b++) {
    for (let r = 1; r <= rowsPerBatch; r++) {
      const provider: ProviderId = rng() < SHARE_A ? 'A' : 'B';
      const banks = COVERAGE[provider];
      const bankCode = banks[randomInt(rng, 0, banks.length - 1)]!;
      // Montos en miles de pesos para que se lean bien.
      const amount = randomInt(rng, MIN_AMOUNT / 1000, MAX_AMOUNT / 1000) * 1000;
      orders.push({ id: `L${b}-${String(r).padStart(6, '0')}`, batch: b, provider, bankCode, amount });
    }
  }
  return orders;
}

export function totalAmount(orders: readonly PaymentOrder[]): number {
  return orders.reduce((s, o) => s + o.amount, 0);
}
