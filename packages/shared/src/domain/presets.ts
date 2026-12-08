import type { PresetId, ProviderId, RunStrategy, TimeProfile, TimeProfileId, LanesMode } from './types';

/** Configuraciones comparadas en la sección 10.3 del caso. */
export const PRESETS: Record<Exclude<PresetId, 'CUSTOM'>, RunStrategy & { label: string }> = {
  E1: { label: 'E1 · Reserva al aprobar + FIFO + reintento a ciegas', fundsMode: 'APPROVAL', lanesMode: 'FIFO', uncertainPolicy: 'NAIVE_RETRY' },
  E2: { label: 'E2 · JIT + FIFO + reintento a ciegas', fundsMode: 'JIT', lanesMode: 'FIFO', uncertainPolicy: 'NAIVE_RETRY' },
  E3: { label: 'E3 · JIT + carriles + consulta sin retener débito', fundsMode: 'JIT', lanesMode: 'PRIORITY', uncertainPolicy: 'QUERY_NO_HOLD' },
  E4: { label: 'E4 · JIT + carriles + débito retenido (propuesto)', fundsMode: 'JIT', lanesMode: 'PRIORITY', uncertainPolicy: 'QUERY_HOLD_DEBIT' },
};

/**
 * Perfiles de tiempo. Los cupos (100 y 25 rps) no se escalan; se escalan el volumen,
 * el TTL de la reserva y el retraso de estado de B, manteniendo retraso de B > TTL.
 */
export const TIME_PROFILES: Record<TimeProfileId, TimeProfile> = {
  demo: {
    id: 'demo',
    batches: 2,
    rowsPerBatch: 5_000,
    amountPerRow: 100_000,
    reservationTtlMs: 60_000,
    bStatusLagMs: 120_000,
    individualBaseRps: 5,
    individualSpikeRps: 80,
    spikeStartMs: 30_000,
    spikeDurationMs: 60_000,
    manualReviewAfterMs: 5 * 60_000,
  },
  full: {
    id: 'full',
    batches: 2,
    rowsPerBatch: 50_000,
    amountPerRow: 100_000,
    reservationTtlMs: 15 * 60_000,
    bStatusLagMs: 30 * 60_000,
    individualBaseRps: 5,
    individualSpikeRps: 80,
    spikeStartMs: 5 * 60_000,
    spikeDurationMs: 10 * 60_000,
    manualReviewAfterMs: 48 * 60 * 60_000,
  },
};

export interface LimiterParams {
  contractRps: number;
  globalRate: number;
  globalCapacity: number;
  bulkRate: number;
  bulkCapacity: number;
  priorityReserve: number;
}

import { CAPABILITIES } from './providers';

const CONTRACT: Record<ProviderId, number> = { A: CAPABILITIES.A.contractRps, B: CAPABILITIES.B.contractRps };

/**
 * Parámetros del token bucket. Tasa + capacidad <= 90 % del contrato para absorber el jitter
 * de red: en cualquier ventana de 1 s se emiten como máximo capacidad + tasa tokens.
 */
export function limiterParams(provider: ProviderId, lanes: LanesMode): LimiterParams {
  const base = provider === 'A'
    ? { globalRate: 85, globalCapacity: 5, bulkRate: 70, bulkCapacity: 5, priorityReserve: 3 }
    : { globalRate: 20, globalCapacity: 2, bulkRate: 20, bulkCapacity: 2, priorityReserve: 1 };
  if (lanes === 'FIFO') {
    // Sin carriles: el masivo compite por el mismo bucket, sin subcupo ni reserva.
    return { contractRps: CONTRACT[provider], ...base, bulkRate: base.globalRate, bulkCapacity: base.globalCapacity, priorityReserve: 0 };
  }
  return { contractRps: CONTRACT[provider], ...base };
}

export function contractRps(provider: ProviderId): number {
  return CONTRACT[provider];
}

/**
 * Cuota local por pod del Gateway cuando Redis no responde (sección 7.2): cupo ÷ réplicas máximas.
 * Nunca supera el límite; solo baja el ritmo mientras dura el failover.
 */
export function localFallbackParams(provider: ProviderId, lanes: LanesMode, maxReplicas: number): LimiterParams {
  const p = limiterParams(provider, lanes);
  const n = Math.max(1, Math.floor(maxReplicas));
  const globalCapacity = Math.max(1, Math.floor(p.globalCapacity / n));
  // Con todas las réplicas en cuota local, la suma (tasa + ráfaga) sigue por debajo del 90 % del contrato.
  const globalRate = Math.min(p.globalRate / n, (p.contractRps * 0.9) / n - globalCapacity);
  return {
    ...p,
    globalRate,
    globalCapacity,
    bulkRate: Math.min(p.bulkRate / n, globalRate),
    bulkCapacity: Math.max(1, Math.floor(p.bulkCapacity / n)),
    priorityReserve: Math.min(p.priorityReserve, globalCapacity - 1),
  };
}
