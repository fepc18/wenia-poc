import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  canTransition,
  decideAfterQuery,
  decideAfterSend,
  decideAfterSlotExpired,
  needsReservation,
  outboxEventFor,
  PRESETS,
  shouldEscalateToManualReview,
  type RunStrategy,
} from '../src/domain';

const LAG = 120_000;
const E1 = PRESETS.E1 as RunStrategy;
const E2 = PRESETS.E2 as RunStrategy;
const E3 = PRESETS.E3 as RunStrategy;
const E4 = PRESETS.E4 as RunStrategy;
const IDEMPOTENT = CAPABILITIES.A;
const NOT_IDEMPOTENT = CAPABILITIES.B;

describe('capabilities', () => {
  it('A es idempotente y admite cancelar; B no', () => {
    expect(CAPABILITIES.A).toMatchObject({ idempotent: true, cancelAfterSend: true, contractRps: 100 });
    expect(CAPABILITIES.B).toMatchObject({ idempotent: false, cancelAfterSend: false, contractRps: 25 });
  });
});

describe('needsReservation', () => {
  it.each([
    ['NONE', true],
    ['RELEASED', true],
    ['RESERVED', false],
    ['DEBITED', false],
    ['UNFUNDED', false],
  ] as const)('JIT con %s → %s', (debit, expected) => {
    expect(needsReservation(E4, debit)).toBe(expected);
  });

  it('reserva al aprobar vuelve a pedir la reserva antes de cada envío salvo si ya debitó', () => {
    expect(needsReservation(E1, 'RESERVED')).toBe(true);
    expect(needsReservation(E1, 'DEBITED')).toBe(false);
  });
});

describe('decideAfterSend (decide por capacidades, no por nombre)', () => {
  it('ACK confirma el débito y termina en SUBMITTED', () => {
    expect(decideAfterSend(E4, IDEMPOTENT, 'ACK', 'RESERVED', LAG)).toEqual({ next: 'SUBMITTED', debitAction: 'CONFIRM' });
  });

  it('ACK de un pago con débito retenido no vuelve a confirmar', () => {
    expect(decideAfterSend(E4, NOT_IDEMPOTENT, 'ACK', 'DEBITED', LAG)).toEqual({ next: 'SUBMITTED', debitAction: 'NONE' });
  });

  it('error transitorio en JIT libera la reserva y reintenta', () => {
    expect(decideAfterSend(E4, NOT_IDEMPOTENT, 'TRANSIENT', 'RESERVED', LAG)).toEqual({ next: 'READY', debitAction: 'RELEASE' });
  });

  it('error transitorio con reserva al aprobar conserva la reserva', () => {
    expect(decideAfterSend(E1, NOT_IDEMPOTENT, 'TRANSIENT', 'RESERVED', LAG)).toEqual({ next: 'READY', debitAction: 'NONE' });
  });

  it('E2: timeout se reintenta a ciegas (causa duplicados en un proveedor no idempotente)', () => {
    expect(decideAfterSend(E2, NOT_IDEMPOTENT, 'TIMEOUT', 'RESERVED', LAG).next).toBe('READY');
  });

  it('E4: timeout en un proveedor no idempotente retiene el débito y consulta tras el retraso de estado', () => {
    expect(decideAfterSend(E4, NOT_IDEMPOTENT, 'TIMEOUT', 'RESERVED', LAG)).toEqual({ next: 'UNCERTAIN', debitAction: 'CONFIRM', checkInMs: LAG });
  });

  it('E4: timeout en un proveedor idempotente reenvía con la misma clave al segundo siguiente', () => {
    expect(decideAfterSend(E4, IDEMPOTENT, 'TIMEOUT', 'RESERVED', LAG)).toEqual({ next: 'UNCERTAIN', debitAction: 'CONFIRM', checkInMs: 1000 });
  });

  it('E3: timeout queda incierto sin retener el débito', () => {
    expect(decideAfterSend(E3, NOT_IDEMPOTENT, 'TIMEOUT', 'RESERVED', LAG)).toEqual({ next: 'UNCERTAIN', debitAction: 'NONE', checkInMs: LAG });
  });

  it('un proveedor nuevo no idempotente recibe el mismo trato que B sin cambiar el código', () => {
    const C = { idempotent: false };
    expect(decideAfterSend(E4, C, 'TIMEOUT', 'RESERVED', LAG).checkInMs).toBe(LAG);
  });
});

describe('decideAfterQuery', () => {
  it('si el pago existe y el débito no se retuvo, confirma (en E3 puede fallar por reserva vencida)', () => {
    expect(decideAfterQuery(true, 'RESERVED')).toEqual({ next: 'SUBMITTED', debitAction: 'CONFIRM' });
  });
  it('si no existe, reenvía (UNCERTAIN → SENDING) con cupo nuevo y sin nueva reserva', () => {
    expect(decideAfterQuery(false, 'DEBITED')).toEqual({ next: 'SENDING', debitAction: 'NONE' });
    expect(canTransition('UNCERTAIN', 'SENDING')).toBe(true);
  });
});

describe('decideAfterSlotExpired (S8)', () => {
  const SLOT = 5_000;
  it('con reserva vigente y margen, pide otro cupo de envío', () => {
    expect(decideAfterSlotExpired(E4, 'RESERVED', 50_000, SLOT)).toEqual({ action: 'NEW_SLOT' });
  });
  it('con la reserva por vencer, libera y vuelve a READY', () => {
    expect(decideAfterSlotExpired(E4, 'RESERVED', 8_000, SLOT)).toEqual({ action: 'BACK_TO_READY', debitAction: 'RELEASE' });
    expect(canTransition('SENDING', 'READY')).toBe(true);
  });
  it('un reenvío ya debitado solo pide otro cupo', () => {
    expect(decideAfterSlotExpired(E4, 'DEBITED', null, SLOT)).toEqual({ action: 'NEW_SLOT' });
  });
  it('con reserva al aprobar no libera: Accounts recrea la reserva antes del próximo envío', () => {
    expect(decideAfterSlotExpired(E1, 'RESERVED', null, SLOT)).toEqual({ action: 'BACK_TO_READY', debitAction: 'NONE' });
  });
});

describe('MANUAL_REVIEW', () => {
  it('un incierto pasa a revisión manual al vencer el plazo', () => {
    expect(shouldEscalateToManualReview(0, 299_999, 300_000)).toBe(false);
    expect(shouldEscalateToManualReview(0, 300_000, 300_000)).toBe(true);
    expect(shouldEscalateToManualReview(null, 1e12, 300_000)).toBe(false);
    expect(canTransition('UNCERTAIN', 'MANUAL_REVIEW')).toBe(true);
  });
  it('no se sale de MANUAL_REVIEW por el flujo automático', () => {
    expect(canTransition('MANUAL_REVIEW', 'SENDING')).toBe(false);
  });
});

describe('canTransition', () => {
  it('los estados terminales nunca cambian', () => {
    for (const to of ['READY', 'SENDING', 'UNCERTAIN', 'CANCELLED'] as const) {
      expect(canTransition('SUBMITTED', to)).toBe(false);
      expect(canTransition('REJECTED_NO_FUNDS', to)).toBe(false);
    }
  });
  it('solo se cancela lo que no ha salido', () => {
    expect(canTransition('READY', 'CANCELLED')).toBe(true);
    expect(canTransition('SENDING', 'CANCELLED')).toBe(false);
  });
  it('un incierto nunca vuelve a READY: o se confirma, o se reenvía, o va a revisión', () => {
    expect(canTransition('UNCERTAIN', 'READY')).toBe(false);
  });
});

describe('outbox', () => {
  it.each([
    ['SUBMITTED', 'payment.submitted'],
    ['UNCERTAIN', 'payment.uncertain'],
    ['REJECTED_NO_FUNDS', 'payment.rejected'],
    ['CANCELLED', 'payment.cancelled'],
    ['QUEUED', null],
  ] as const)('%s → %s', (state, event) => {
    expect(outboxEventFor(state)).toBe(event);
  });
});
