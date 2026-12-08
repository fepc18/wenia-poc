import type { AccountsMetrics } from '@poc/shared/domain';
import type { Handler } from './http';

/**
 * Doble de Accounts: un saldo de empresa, reservas idempotentes por referencia con TTL,
 * confirmación solo con reserva vigente. Node es monohilo, así que cada operación es atómica.
 */
export class AccountsSim {
  private balance = 0;
  private ttlMs = 15 * 60_000;
  private held = 0;
  private reservations = new Map<string, { amount: number; expiresAt: number }>();
  private debited = new Set<string>();
  private m = { expired: 0, debits: 0, confirmExpired: 0, rejectedNoFunds: 0, debitedTotal: 0, minAvailable: 0, maxHeld: 0, initial: 0 };

  constructor() {
    setInterval(() => this.expire(Date.now()), 250).unref();
  }

  reset(balance: number, ttlMs: number): void {
    this.balance = balance;
    this.ttlMs = ttlMs;
    this.held = 0;
    this.reservations.clear();
    this.debited.clear();
    this.m = { expired: 0, debits: 0, confirmExpired: 0, rejectedNoFunds: 0, debitedTotal: 0, minAvailable: balance, maxHeld: 0, initial: balance };
  }

  private expire(now: number): void {
    for (const [ref, r] of this.reservations) {
      if (r.expiresAt <= now) {
        this.reservations.delete(ref);
        this.held -= r.amount;
        this.m.expired++;
      }
    }
  }

  private available(): number {
    return this.balance - this.held;
  }

  reserve(ref: string, amount: number): 'RESERVED' | 'ALREADY_RESERVED' | 'INSUFFICIENT_FUNDS' {
    const now = Date.now();
    const cur = this.reservations.get(ref);
    if (cur && cur.expiresAt > now) return 'ALREADY_RESERVED';
    if (cur) {
      // Vencida pero aún no barrida.
      this.reservations.delete(ref);
      this.held -= cur.amount;
      this.m.expired++;
    }
    if (this.debited.has(ref)) return 'ALREADY_RESERVED';
    if (this.available() < amount) {
      this.m.rejectedNoFunds++;
      return 'INSUFFICIENT_FUNDS';
    }
    this.reservations.set(ref, { amount, expiresAt: now + this.ttlMs });
    this.held += amount;
    this.m.minAvailable = Math.min(this.m.minAvailable, this.available());
    this.m.maxHeld = Math.max(this.m.maxHeld, this.held);
    return 'RESERVED';
  }

  confirm(ref: string): 'DEBITED' | 'ALREADY_DEBITED' | 'RESERVATION_EXPIRED' {
    if (this.debited.has(ref)) return 'ALREADY_DEBITED';
    const r = this.reservations.get(ref);
    const now = Date.now();
    if (!r || r.expiresAt <= now) {
      if (r) {
        this.reservations.delete(ref);
        this.held -= r.amount;
        this.m.expired++;
      }
      this.m.confirmExpired++; // el proveedor ejecutó un pago que no se pudo debitar
      return 'RESERVATION_EXPIRED';
    }
    this.reservations.delete(ref);
    this.held -= r.amount;
    this.balance -= r.amount;
    this.debited.add(ref);
    this.m.debits++;
    this.m.debitedTotal += r.amount;
    this.m.minAvailable = Math.min(this.m.minAvailable, this.available());
    return 'DEBITED';
  }

  release(ref: string): void {
    const r = this.reservations.get(ref);
    if (r) {
      this.reservations.delete(ref);
      this.held -= r.amount;
    }
  }

  metrics(): AccountsMetrics {
    this.expire(Date.now());
    return {
      balance: this.balance,
      held: this.held,
      available: this.available(),
      debitedTotal: this.m.debitedTotal,
      activeReservations: this.reservations.size,
      expired: this.m.expired,
      debits: this.m.debits,
      confirmExpired: this.m.confirmExpired,
      rejectedNoFunds: this.m.rejectedNoFunds,
      minAvailable: this.m.minAvailable,
      maxHeld: this.m.maxHeld,
      ttlMs: this.ttlMs,
    };
  }
}

function str(v: unknown): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 64) throw new Error('ref inválida');
  return v;
}
function amt(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error('amount inválido');
  return v;
}

export function accountsHandler(sim: AccountsSim): Handler {
  return ({ method, path, body }) => {
    const b = (body ?? {}) as Record<string, unknown>;
    if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
    if (method === 'GET' && path === '/metrics') return { status: 200, body: sim.metrics() };
    if (method === 'POST' && path === '/admin/reset') {
      const balance = b.balance;
      const ttlMs = b.ttlMs;
      if (typeof balance !== 'number' || balance < 0 || typeof ttlMs !== 'number' || ttlMs <= 0) throw new Error('reset inválido');
      sim.reset(balance, ttlMs);
      return { status: 204 };
    }
    if (method === 'POST' && path === '/reserve') {
      const r = sim.reserve(str(b.ref), amt(b.amount));
      return r === 'INSUFFICIENT_FUNDS'
        ? { status: 409, body: { error: { code: r, message: 'Fondos insuficientes' } } }
        : { status: 200, body: { status: r } };
    }
    if (method === 'POST' && path === '/reserve-batch') {
      const items = b.items;
      if (!Array.isArray(items) || items.length > 5_000) throw new Error('items inválido');
      const reserved: string[] = [];
      const rejected: string[] = [];
      for (const it of items as Record<string, unknown>[]) {
        const ref = str(it.ref);
        (sim.reserve(ref, amt(it.amount)) === 'INSUFFICIENT_FUNDS' ? rejected : reserved).push(ref);
      }
      return { status: 200, body: { reserved, rejected } };
    }
    if (method === 'POST' && path === '/confirm') {
      const r = sim.confirm(str(b.ref));
      return r === 'RESERVATION_EXPIRED'
        ? { status: 410, body: { error: { code: r, message: 'La reserva no existe o venció' } } }
        : { status: 200, body: { status: r } };
    }
    if (method === 'POST' && path === '/release') {
      sim.release(str(b.ref));
      return { status: 200, body: { status: 'RELEASED' } };
    }
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'ruta no encontrada' } } };
  };
}
