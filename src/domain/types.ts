/** Proveedores bancarios del caso. */
export type ProviderId = 'A' | 'B';
export const PROVIDERS: readonly ProviderId[] = ['A', 'B'];

/**
 * Estrategia de fondos que se compara:
 * - APPROVAL: reservar todo el lote en Accounts cuando se aprueba (propuesta del squad).
 * - JIT: reservar cada orden justo antes de enviarla, con el cupo del proveedor ya obtenido.
 */
export type FundsMode = 'APPROVAL' | 'JIT';
export const FUNDS_MODES: readonly FundsMode[] = ['APPROVAL', 'JIT'];

export interface PaymentOrder {
  /** Referencia única: es la llave de la reserva en Accounts y del pago en el proveedor. */
  id: string;
  batch: number;
  provider: ProviderId;
  bankCode: string;
  /** Pesos colombianos, entero. */
  amount: number;
}

export type OrderOutcome = 'SUBMITTED' | 'REJECTED_NO_FUNDS';

/** Dónde se rechazó una orden por falta de fondos. */
export type RejectionStage = 'approval' | 'send';
