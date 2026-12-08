import type { FundsMode, ProviderId } from './types';

export interface AccountsMetrics {
  balance: number;
  held: number;
  available: number;
  debitedTotal: number;
  debits: number;
  /** Reservas que vencieron por TTL antes de confirmarse o liberarse. */
  expired: number;
  expiredAmount: number;
  /** Reservas que se volvieron a crear después de vencer (la garantía de la aprobación se perdió). */
  recreated: number;
  /** Confirmaciones de débito que llegaron con la reserva ya vencida: pago ejecutado sin débito. */
  confirmExpired: number;
  rejectedNoFunds: number;
  minAvailable: number;
  maxHeld: number;
}

export interface ProviderMetrics {
  name: ProviderId;
  limit: number;
  calls: number;
  payments: number;
  duplicates: number;
  rejected429: number;
  maxRps: number;
}

/** Muestra tomada cada segundo durante la corrida (para la gráfica de la interfaz). */
export interface Sample {
  tMs: number;
  resolved: number;
  held: number;
  expired: number;
  confirmExpired: number;
}

export interface RunResult {
  mode: FundsMode;
  profile: string;
  seed: number;
  fundsRatio: number;
  orders: number;
  totalAmount: number;
  initialBalance: number;
  submitted: number;
  rejectedAtApproval: number;
  rejectedAtSend: number;
  /** Reservas pedidas otra vez para una orden ya rechazada (debe ser 0). */
  rejectedRetries: number;
  approvalMs: number;
  firstPaymentMs: number;
  durationMs: number;
  /** Edad de la reserva al momento de debitar: cuánto tiempo estuvo el dinero bloqueado por orden. */
  reservationAgeMs: { p50: number; p95: number; max: number };
  accounts: AccountsMetrics;
  providers: Record<ProviderId, ProviderMetrics>;
  /** Evolución de la corrida, una muestra por segundo. */
  timeline: Sample[];
}
