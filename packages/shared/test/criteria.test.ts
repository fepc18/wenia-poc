import { describe, expect, it } from 'vitest';
import { evaluateCriteria, type RunMetrics } from '../src/domain';

function metrics(over: Partial<RunMetrics> = {}): RunMetrics {
  return {
    runId: 1,
    strategy: { preset: 'E4', fundsMode: 'JIT', lanesMode: 'PRIORITY', uncertainPolicy: 'QUERY_HOLD_DEBIT' },
    initialBalance: 1000,
    counts: { A: { SUBMITTED: 6 }, B: { SUBMITTED: 4 } },
    totals: { SUBMITTED: 10 },
    instructionsTotal: 10,
    pending: 0,
    accounts: { balance: 0, held: 0, available: 0, debitedTotal: 1000, activeReservations: 0, expired: 0, debits: 10, confirmExpired: 0, rejectedNoFunds: 0, minAvailable: 0, maxHeld: 200, ttlMs: 60000 },
    providers: {
      A: { name: 'A', limit: 100, calls: 1, creates: 1, queries: 0, rejected429: 0, transient: 0, lost: 0, payments: 6, duplicates: 0, maxRps: 88, individualCalls: 0, series: [] },
      B: { name: 'B', limit: 25, calls: 1, creates: 1, queries: 0, rejected429: 0, transient: 0, lost: 0, payments: 4, duplicates: 0, maxRps: 22, individualCalls: 0, series: [] },
    },
    individual: { count: 100, p50Ms: 0, p95Ms: 40, maxMs: 300, pending: 0 },
    startedAt: null,
    bulkFinishedAt: null,
    bulkDurationS: null,
    finished: true,
    ...over,
  };
}

describe('evaluateCriteria', () => {
  it('una corrida limpia cumple los 6 criterios', () => {
    expect(evaluateCriteria(metrics()).every((c) => c.status === 'PASS')).toBe(true);
  });

  it('un duplicado falla de inmediato, aunque la corrida no haya terminado', () => {
    const m = metrics({ finished: false });
    m.providers.B!.duplicates = 1;
    expect(evaluateCriteria(m).find((c) => c.id === 'duplicates')?.status).toBe('FAIL');
  });

  it('debitar más que el saldo inicial falla el criterio de fondos', () => {
    const m = metrics();
    m.accounts!.debitedTotal = 1100;
    expect(evaluateCriteria(m).find((c) => c.id === 'funds')?.status).toBe('FAIL');
  });

  it('una respuesta 429 incumple el criterio de rps', () => {
    const m = metrics();
    m.providers.A!.rejected429 = 1;
    expect(evaluateCriteria(m).find((c) => c.id === 'rps')?.status).toBe('FAIL');
  });
});
