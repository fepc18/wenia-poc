import type { ProviderId } from './types';

/**
 * Perfil de la corrida. El caso real es "completo": 2 lotes de 50.000 filas y reservas
 * que vencen a los 15 min. "rapido" escala el volumen y el TTL conservando la relación que
 * importa: el tiempo de envío de un lote al ritmo del cupo supera el TTL de la reserva.
 */
export interface Profile {
  name: string;
  batches: number;
  rowsPerBatch: number;
  /** Vida de una reserva en Accounts. */
  reservationTtlMs: number;
}

export const PROFILES: Record<string, Profile> = {
  rapido: { name: 'rapido', batches: 2, rowsPerBatch: 2_000, reservationTtlMs: 30_000 },
  completo: { name: 'completo', batches: 2, rowsPerBatch: 50_000, reservationTtlMs: 15 * 60_000 },
  /** Solo para las pruebas automáticas. */
  prueba: { name: 'prueba', batches: 2, rowsPerBatch: 100, reservationTtlMs: 1_500 },
};

/** Cupo contractual de cada proveedor (rps, del caso). */
export const CONTRACT_RPS: Record<ProviderId, number> = { A: 100, B: 25 };

/**
 * Token bucket del limitador global. Tasa + capacidad ≤ 90 % del contrato, para dejar margen
 * a la latencia de red: en cualquier segundo se emiten como máximo capacidad + tasa tokens.
 */
export const LIMITER: Record<ProviderId, { ratePerSec: number; capacity: number }> = {
  A: { ratePerSec: 85, capacity: 5 },
  B: { ratePerSec: 20, capacity: 2 },
};

/** Envíos concurrentes por proveedor (suficientes para que el cuello de botella sea el cupo). */
export const WORKERS: Record<ProviderId, number> = { A: 24, B: 8 };

/** Latencia simulada de un proveedor sano, uniforme entre estos valores (ms). */
export const PROVIDER_LATENCY_MS = { min: 20, max: 80 };

/** Proporción de órdenes hacia bancos que cubre A (el resto, B). */
export const SHARE_A = 0.65;
