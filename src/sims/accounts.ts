import type { AccountsMetrics } from '../domain/result';

export type ReserveStatus = 'RESERVED' | 'ALREADY_RESERVED' | 'ALREADY_DEBITED' | 'INSUFFICIENT_FUNDS';
export type ConfirmStatus = 'DEBITED' | 'ALREADY_DEBITED' | 'RESERVATION_EXPIRED';

interface Reservation {
  amount: number;
  expiresAt: number;
}

/**
 * Doble de Accounts con el contrato que supone la arquitectura (S2): reserva idempotente por
 * referencia con TTL, confirmación solo con reserva vigente y liberación. Un solo saldo de empresa.
 * Se comporta como un servicio sano: no inyecta errores.
 */
export class AccountsSim {
  private balance = 0;
  private held = 0;
  private ttlMs = 900_000;
  private reservations = new Map<string, Reservation>();
  private debitedRefs = new Map<string, number>();
  private expiredRefs = new Set<string>();
  private m = this.zero();

  constructor(private readonly now: () => number = Date.now) {}

  private zero() {
    return { debitedTotal: 0, debits: 0, expired: 0, expiredAmount: 0, recreated: 0, confirmExpired: 0, rejectedNoFunds: 0, minAvailable: 0, maxHeld: 0 };
  }

  reset(balance: number, ttlMs: number): void {
    this.balance = balance;
    this.held = 0;
    this.ttlMs = ttlMs;
    this.reservations.clear();
    this.debitedRefs.clear();
    this.expiredRefs.clear();
    this.m = { ...this.zero(), minAvailable: balance };
  }

  /** Vence las reservas cuyo TTL pasó y devuelve el dinero al disponible. */
  sweep(): void {
    const now = this.now();
    for (const [ref, r] of this.reservations) {
      if (r.expiresAt <= now) {
        this.reservations.delete(ref);
        this.held -= r.amount;
        this.expiredRefs.add(ref);
        this.m.expired++;
        this.m.expiredAmount += r.amount;
      }
    }
  }

  reserve(ref: string, amount: number): ReserveStatus {
    this.sweep();
    if (this.debitedRefs.has(ref)) return 'ALREADY_DEBITED';
    if (this.reservations.has(ref)) return 'ALREADY_RESERVED';
    if (this.balance - this.held < amount) {
      this.m.rejectedNoFunds++;
      return 'INSUFFICIENT_FUNDS';
    }
    this.reservations.set(ref, { amount, expiresAt: this.now() + this.ttlMs });
    this.held += amount;
    if (this.expiredRefs.delete(ref)) this.m.recreated++;
    this.track();
    return 'RESERVED';
  }

  /** Reserva en orden; lo que no alcanza queda rechazado (sin reintento). */
  reserveBatch(items: readonly { ref: string; amount: number }[]): { reserved: string[]; rejected: string[] } {
    const reserved: string[] = [];
    const rejected: string[] = [];
    for (const it of items) (this.reserve(it.ref, it.amount) === 'INSUFFICIENT_FUNDS' ? rejected : reserved).push(it.ref);
    return { reserved, rejected };
  }

  confirm(ref: string): ConfirmStatus {
    this.sweep();
    if (this.debitedRefs.has(ref)) return 'ALREADY_DEBITED';
    const r = this.reservations.get(ref);
    if (!r) {
      this.m.confirmExpired++;
      return 'RESERVATION_EXPIRED';
    }
    this.reservations.delete(ref);
    this.held -= r.amount;
    this.balance -= r.amount;
    this.debitedRefs.set(ref, r.amount);
    this.m.debitedTotal += r.amount;
    this.m.debits++;
    this.track();
    return 'DEBITED';
  }

  release(ref: string): void {
    const r = this.reservations.get(ref);
    if (!r) return;
    this.reservations.delete(ref);
    this.held -= r.amount;
  }

  private track(): void {
    this.m.minAvailable = Math.min(this.m.minAvailable, this.balance - this.held);
    this.m.maxHeld = Math.max(this.m.maxHeld, this.held);
  }

  metrics(): AccountsMetrics {
    this.sweep();
    return { balance: this.balance, held: this.held, available: this.balance - this.held, ...this.m };
  }
}
