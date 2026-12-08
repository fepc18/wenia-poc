import type { DebitState, InstructionState, RunStrategy } from './types';
import type { ProviderCapabilities } from './providers';

/**
 * Estados terminales en la PoC. `MANUAL_REVIEW` no es terminal en el diseño (operaciones lo resuelve
 * con la API interna, S12), pero esa API queda fuera de alcance: para la PoC la orden sale del flujo automático.
 */
export const TERMINAL_STATES: readonly InstructionState[] = ['SUBMITTED', 'REJECTED_NO_FUNDS', 'CANCELLED', 'MANUAL_REVIEW'];
export const PENDING_STATES: readonly InstructionState[] = ['READY', 'QUEUED', 'SENDING', 'UNCERTAIN'];

/**
 * Transiciones permitidas (figura A.6). Nunca retroceden, con dos excepciones hacia READY desde SENDING
 * en las que está demostrado que el proveedor no creó el pago: `SLOT_EXPIRED` (el Gateway no llamó)
 * y un error explícito 503/429 (el proveedor respondió que no lo creó).
 */
const ALLOWED: Record<InstructionState, readonly InstructionState[]> = {
  PENDING_APPROVAL: ['READY', 'CANCELLED', 'REJECTED_NO_FUNDS'],
  READY: ['QUEUED', 'CANCELLED'],
  QUEUED: ['SENDING', 'READY', 'REJECTED_NO_FUNDS'],
  SENDING: ['SUBMITTED', 'READY', 'UNCERTAIN'],
  UNCERTAIN: ['SUBMITTED', 'SENDING', 'UNCERTAIN', 'MANUAL_REVIEW'],
  SUBMITTED: [],
  MANUAL_REVIEW: [],
  REJECTED_NO_FUNDS: [],
  CANCELLED: [],
};

export function isTerminal(state: InstructionState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** Transiciones monótonas: un estado terminal nunca cambia. */
export function canTransition(from: InstructionState, to: InstructionState): boolean {
  return ALLOWED[from].includes(to);
}

/** ¿Hay que llamar a Accounts.reserve antes de enviar? */
export function needsReservation(strategy: RunStrategy, debit: DebitState): boolean {
  if (strategy.fundsMode === 'JIT') {
    // JIT: se reserva una vez por orden; solo se vuelve a reservar si se liberó.
    return debit === 'NONE' || debit === 'RELEASED';
  }
  // Reserva al aprobar: se vuelve a pedir antes de cada envío (Accounts la recrea si venció).
  return debit !== 'DEBITED' && debit !== 'UNFUNDED';
}

/** Resultado de `submit` en el Gateway. `SLOT_EXPIRED`: el cupo venció y el Gateway no llamó al proveedor. */
export type ProviderOutcome = 'ACK' | 'TRANSIENT' | 'TIMEOUT' | 'SLOT_EXPIRED';
export type DebitAction = 'CONFIRM' | 'RELEASE' | 'NONE';

export interface Decision {
  next: InstructionState;
  debitAction: DebitAction;
  /** Para UNCERTAIN: en cuánto revisar. */
  checkInMs?: number;
}

const IDEMPOTENT_RESEND_DELAY_MS = 1_000;

/** Qué hacer tras la respuesta del proveedor al crear el pago. Decide por capacidades, no por nombre. */
export function decideAfterSend(
  strategy: RunStrategy,
  caps: Pick<ProviderCapabilities, 'idempotent'>,
  outcome: Exclude<ProviderOutcome, 'SLOT_EXPIRED'>,
  debit: DebitState,
  statusLagMs: number,
): Decision {
  if (outcome === 'ACK') {
    return { next: 'SUBMITTED', debitAction: debit === 'DEBITED' || debit === 'UNFUNDED' ? 'NONE' : 'CONFIRM' };
  }
  const releaseOnRetry: DebitAction = strategy.fundsMode === 'JIT' && debit === 'RESERVED' ? 'RELEASE' : 'NONE';
  if (outcome === 'TRANSIENT') {
    // El pago no se creó (503 o 429 explícito): es seguro reintentar.
    return { next: 'READY', debitAction: releaseOnRetry };
  }
  // TIMEOUT: el pago pudo crearse.
  if (strategy.uncertainPolicy === 'NAIVE_RETRY') {
    return { next: 'READY', debitAction: releaseOnRetry };
  }
  // Idempotente: reenviar con la misma clave enseguida. No idempotente: consultar tras el retraso de estado.
  const checkInMs = caps.idempotent ? IDEMPOTENT_RESEND_DELAY_MS : statusLagMs;
  if (strategy.uncertainPolicy === 'QUERY_HOLD_DEBIT' && debit === 'RESERVED') {
    return { next: 'UNCERTAIN', debitAction: 'CONFIRM', checkInMs };
  }
  return { next: 'UNCERTAIN', debitAction: 'NONE', checkInMs };
}

/**
 * Qué hacer con un incierto de un proveedor no idempotente tras consultar su estado (`get_status`).
 * Si no existe: `SENDING` = reenviar con cupo de envío nuevo y la misma referencia, sin nueva reserva.
 */
export function decideAfterQuery(found: boolean, debit: DebitState): Decision {
  if (found) {
    return { next: 'SUBMITTED', debitAction: debit === 'DEBITED' || debit === 'UNFUNDED' ? 'NONE' : 'CONFIRM' };
  }
  return { next: 'SENDING', debitAction: 'NONE' };
}

export type SlotExpiredDecision = { action: 'NEW_SLOT' } | { action: 'BACK_TO_READY'; debitAction: DebitAction };

/**
 * `SLOT_EXPIRED` (S8): nunca se envía con una reserva vencida. Si a la reserva le queda margen,
 * se pide otro cupo de envío y se reintenta; si no, se libera y la orden vuelve a READY.
 */
export function decideAfterSlotExpired(
  strategy: RunStrategy,
  debit: DebitState,
  reservationRemainingMs: number | null,
  slotTtlMs: number,
): SlotExpiredDecision {
  // Si ya está debitado (reenvío de un incierto), no hay reserva que cuidar.
  if (debit === 'DEBITED' || debit === 'UNFUNDED') return { action: 'NEW_SLOT' };
  if (debit === 'RESERVED' && reservationRemainingMs !== null && reservationRemainingMs > 2 * slotTtlMs) return { action: 'NEW_SLOT' };
  const release: DebitAction = strategy.fundsMode === 'JIT' && debit === 'RESERVED' ? 'RELEASE' : 'NONE';
  return { action: 'BACK_TO_READY', debitAction: release };
}

/** ¿Un incierto ya superó el plazo y pasa a revisión manual (48 h en el diseño)? */
export function shouldEscalateToManualReview(uncertainSinceMs: number | null, nowMs: number, manualReviewAfterMs: number): boolean {
  return uncertainSinceMs !== null && nowMs - uncertainSinceMs >= manualReviewAfterMs;
}

/** Evento de dominio que publica el outbox al entrar en cada estado (sección 9 del documento). */
export function outboxEventFor(to: InstructionState): string | null {
  switch (to) {
    case 'SUBMITTED':
      return 'payment.submitted';
    case 'UNCERTAIN':
      return 'payment.uncertain';
    case 'REJECTED_NO_FUNDS':
      return 'payment.rejected';
    case 'CANCELLED':
      return 'payment.cancelled';
    case 'MANUAL_REVIEW':
      return 'payment.manual_review';
    default:
      return null;
  }
}
