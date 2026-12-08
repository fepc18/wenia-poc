import { describe, expect, it } from 'vitest';
import { AccountsSim } from '../src/sims/accounts';

function sim(balance: number, ttlMs: number) {
  let now = 0;
  const acc = new AccountsSim(() => now);
  acc.reset(balance, ttlMs);
  return { acc, advance: (ms: number) => (now += ms) };
}

describe('AccountsSim', () => {
  it('la reserva es idempotente por referencia y nunca sobre-compromete el saldo', () => {
    const { acc } = sim(1_000, 10_000);
    expect(acc.reserve('r1', 600)).toBe('RESERVED');
    expect(acc.reserve('r1', 600)).toBe('ALREADY_RESERVED');
    expect(acc.reserve('r2', 600)).toBe('INSUFFICIENT_FUNDS');
    expect(acc.metrics()).toMatchObject({ held: 600, available: 400, rejectedNoFunds: 1 });
  });

  it('confirma una sola vez y descuenta el saldo', () => {
    const { acc } = sim(1_000, 10_000);
    acc.reserve('r1', 300);
    expect(acc.confirm('r1')).toBe('DEBITED');
    expect(acc.confirm('r1')).toBe('ALREADY_DEBITED');
    expect(acc.reserve('r1', 300)).toBe('ALREADY_DEBITED');
    expect(acc.metrics()).toMatchObject({ balance: 700, held: 0, debitedTotal: 300, debits: 1 });
  });

  it('una reserva vencida libera el dinero, se cuenta, y confirmarla es un pago sin débito', () => {
    const { acc, advance } = sim(1_000, 10_000);
    acc.reserve('r1', 500);
    advance(10_001);
    expect(acc.confirm('r1')).toBe('RESERVATION_EXPIRED');
    expect(acc.metrics()).toMatchObject({ expired: 1, expiredAmount: 500, confirmExpired: 1, available: 1_000 });
  });

  it('recrear una reserva vencida se cuenta como recreada', () => {
    const { acc, advance } = sim(1_000, 10_000);
    acc.reserve('r1', 500);
    advance(10_001);
    expect(acc.reserve('r1', 500)).toBe('RESERVED');
    expect(acc.metrics()).toMatchObject({ expired: 1, recreated: 1, held: 500 });
  });

  it('reserveBatch reserva en orden y rechaza lo que no alcanza', () => {
    const { acc } = sim(1_000, 10_000);
    const r = acc.reserveBatch([
      { ref: 'a', amount: 400 },
      { ref: 'b', amount: 400 },
      { ref: 'c', amount: 400 },
      { ref: 'd', amount: 200 },
    ]);
    expect(r).toEqual({ reserved: ['a', 'b', 'd'], rejected: ['c'] });
    expect(acc.metrics().maxHeld).toBe(1_000);
  });

  it('liberar devuelve el dinero sin contar vencimiento', () => {
    const { acc } = sim(1_000, 10_000);
    acc.reserve('r1', 500);
    acc.release('r1');
    expect(acc.metrics()).toMatchObject({ held: 0, expired: 0, available: 1_000 });
  });
});
