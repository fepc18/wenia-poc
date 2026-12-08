import { describe, expect, it } from 'vitest';
import { allPass, evaluate, verdict, type RunResult } from '../src/domain';

function result(over: Partial<RunResult> = {}, acc: Partial<RunResult['accounts']> = {}): RunResult {
  return {
    mode: 'JIT', profile: 'prueba', seed: 1, fundsRatio: 1, orders: 10, totalAmount: 1_000, initialBalance: 1_000,
    submitted: 10, rejectedAtApproval: 0, rejectedAtSend: 0, rejectedRetries: 0, approvalMs: 0, firstPaymentMs: 10, durationMs: 100,
    reservationAgeMs: { p50: 50, p95: 80, max: 90 },
    accounts: { balance: 0, held: 0, available: 0, debitedTotal: 1_000, debits: 10, expired: 0, expiredAmount: 0, recreated: 0, confirmExpired: 0, rejectedNoFunds: 0, minAvailable: 0, maxHeld: 100, ...acc },
    providers: {
      A: { name: 'A', limit: 100, calls: 6, payments: 6, duplicates: 0, rejected429: 0, maxRps: 6 },
      B: { name: 'B', limit: 25, calls: 4, payments: 4, duplicates: 0, rejected429: 0, maxRps: 4 },
    },
    timeline: [],
    ...over,
  };
}

describe('criterios', () => {
  it('una corrida limpia cumple los 6', () => {
    expect(evaluate(result())).toHaveLength(6);
    expect(allPass(evaluate(result()))).toBe(true);
  });

  it('una reserva vencida o un pago sin débito incumplen', () => {
    expect(evaluate(result({}, { expired: 1 })).find((c) => c.id === 'expired')!.pass).toBe(false);
    expect(evaluate(result({}, { confirmExpired: 1 })).find((c) => c.id === 'unfunded')!.pass).toBe(false);
  });

  it('superar el cupo o recibir un 429 incumple', () => {
    const r = result();
    r.providers.B.maxRps = 26;
    expect(evaluate(r).find((c) => c.id === 'rps')!.pass).toBe(false);
  });

  it('con fondos al 70 % exige rechazos sin reintento', () => {
    expect(evaluate(result({ fundsRatio: 0.7 })).find((c) => c.id === 'noFunds')!.pass).toBe(false);
    expect(evaluate(result({ fundsRatio: 0.7, submitted: 7, rejectedAtSend: 3 })).find((c) => c.id === 'noFunds')!.pass).toBe(true);
    expect(evaluate(result({ fundsRatio: 0.7, submitted: 7, rejectedAtSend: 3, rejectedRetries: 1 })).find((c) => c.id === 'noFunds')!.pass).toBe(false);
  });

  it('el veredicto exige JIT limpio y que reservar al aprobar sí deje vencer reservas', () => {
    expect(verdict([result(), result({ mode: 'APPROVAL' }, { expired: 5 })]).confirmed).toBe(true);
    expect(verdict([result(), result({ mode: 'APPROVAL' })]).confirmed).toBe(false);
    expect(verdict([result({}, { expired: 1 }), result({ mode: 'APPROVAL' }, { expired: 5 })]).confirmed).toBe(false);
  });
});
