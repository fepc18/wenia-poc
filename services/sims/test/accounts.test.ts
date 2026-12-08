import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsSim } from '../src/accounts';

describe('AccountsSim', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reserva de forma idempotente por referencia y nunca sobre-compromete', () => {
    const a = new AccountsSim();
    a.reset(250, 60_000);
    expect(a.reserve('r1', 100)).toBe('RESERVED');
    expect(a.reserve('r1', 100)).toBe('ALREADY_RESERVED');
    expect(a.reserve('r2', 100)).toBe('RESERVED');
    expect(a.reserve('r3', 100)).toBe('INSUFFICIENT_FUNDS');
    expect(a.metrics().available).toBe(50);
  });

  it('la confirmación con reserva vigente debita una sola vez', () => {
    const a = new AccountsSim();
    a.reset(100, 60_000);
    a.reserve('r1', 100);
    expect(a.confirm('r1')).toBe('DEBITED');
    expect(a.confirm('r1')).toBe('ALREADY_DEBITED');
    expect(a.metrics()).toMatchObject({ balance: 0, debitedTotal: 100, debits: 1 });
  });

  it('una reserva vencida libera el saldo y su confirmación cuenta como pago sin débito', () => {
    const a = new AccountsSim();
    a.reset(100, 1_000);
    a.reserve('r1', 100);
    vi.advanceTimersByTime(1_500);
    expect(a.metrics()).toMatchObject({ expired: 1, available: 100 });
    expect(a.confirm('r1')).toBe('RESERVATION_EXPIRED');
    expect(a.metrics().confirmExpired).toBe(1);
  });

  it('liberar devuelve el saldo sin contar vencimiento', () => {
    const a = new AccountsSim();
    a.reset(100, 60_000);
    a.reserve('r1', 100);
    a.release('r1');
    expect(a.metrics()).toMatchObject({ available: 100, expired: 0 });
  });
});
