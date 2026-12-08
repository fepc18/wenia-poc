import type { ProviderId } from './types';

/**
 * Capacidades que declara cada proveedor en el puerto del Provider Gateway (`capabilities`).
 * Disbursements decide con estas capacidades, nunca con `if proveedor == B` (sección 9 del documento).
 */
export interface ProviderCapabilities {
  provider: ProviderId;
  /** Acepta Idempotency-Key: un reenvío con la misma clave no crea otro pago. */
  idempotent: boolean;
  /** Admite cancelar después de enviar (`CANCEL_REQUESTED`); si no, `CANCEL_NOT_POSSIBLE`. */
  cancelAfterSend: boolean;
  /** Cómo llega la confirmación: push (webhook), consulta o reporte. */
  confirmation: 'push' | 'poll' | 'report';
  /** Cupo contractual en rps (creación + consultas). */
  contractRps: number;
}

export const CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  A: { provider: 'A', idempotent: true, cancelAfterSend: true, confirmation: 'push', contractRps: 100 },
  B: { provider: 'B', idempotent: false, cancelAfterSend: false, confirmation: 'poll', contractRps: 25 },
};

/**
 * Matriz de cobertura versionada (en producción la administra operaciones en el Gateway).
 * En la PoC: códigos de banco ficticios. Orden de preferencia: A si cubre, si no B.
 */
export interface CoverageMatrix {
  version: string;
  banks: Record<ProviderId, readonly string[]>;
  preference: readonly ProviderId[];
}

export const COVERAGE_MATRIX: CoverageMatrix = {
  version: 'cov-2026-12-07',
  banks: {
    A: ['0001', '0002', '0007', '0013', '0019'],
    B: ['0051', '0052', '0060'],
  },
  preference: ['A', 'B'],
};

/** Compatibilidad: bancos por proveedor de la matriz vigente. */
export const COVERAGE = COVERAGE_MATRIX.banks;

/** Resuelve la ruta por cobertura: el primer proveedor de la preferencia que cubre al banco. */
export function routeBank(bankCode: string, matrix: CoverageMatrix = COVERAGE_MATRIX): ProviderId | null {
  for (const p of matrix.preference) {
    if (matrix.banks[p].includes(bankCode)) return p;
  }
  return null;
}

/** Código de motivo normalizado cuando ningún proveedor cubre al beneficiario. */
export const SIN_COBERTURA = 'SIN_COBERTURA';
