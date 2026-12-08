import type { AccountsMetrics, ProviderMetrics } from '../domain/criteria';
import type { ProviderId } from '../domain/types';
import { config } from './config';

export class HttpTimeoutError extends Error {
  constructor(url: string) {
    super(`timeout en ${url}`);
    this.name = 'HttpTimeoutError';
  }
}

interface HttpResult<T> {
  status: number;
  body: T;
}

export async function call<T>(method: string, url: string, body?: unknown, timeoutMs = 5_000, headers: Record<string, string> = {}): Promise<HttpResult<T>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') throw new HttpTimeoutError(url);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Accounts ----------

export type ReserveResult = 'RESERVED' | 'ALREADY_RESERVED' | 'INSUFFICIENT_FUNDS';
export type ConfirmResult = 'DEBITED' | 'ALREADY_DEBITED' | 'RESERVATION_EXPIRED';

export const accounts = {
  async reset(balance: number, ttlMs: number): Promise<void> {
    const r = await call('POST', `${config.accountsUrl}/admin/reset`, { balance, ttlMs });
    if (r.status >= 300) throw new Error(`accounts reset: ${r.status}`);
  },
  async reserve(ref: string, amount: number): Promise<ReserveResult> {
    const r = await call<{ status?: ReserveResult }>('POST', `${config.accountsUrl}/reserve`, { ref, amount });
    if (r.status === 409) return 'INSUFFICIENT_FUNDS';
    if (r.status !== 200 || !r.body.status) throw new Error(`accounts reserve: ${r.status}`);
    return r.body.status;
  },
  async reserveBatch(items: { ref: string; amount: number }[]): Promise<{ reserved: string[]; rejected: string[] }> {
    const r = await call<{ reserved: string[]; rejected: string[] }>('POST', `${config.accountsUrl}/reserve-batch`, { items }, 30_000);
    if (r.status !== 200) throw new Error(`accounts reserve-batch: ${r.status}`);
    return r.body;
  },
  async confirm(ref: string): Promise<ConfirmResult> {
    const r = await call<{ status?: ConfirmResult }>('POST', `${config.accountsUrl}/confirm`, { ref });
    if (r.status === 410) return 'RESERVATION_EXPIRED';
    if (r.status !== 200 || !r.body.status) throw new Error(`accounts confirm: ${r.status}`);
    return r.body.status;
  },
  async release(ref: string): Promise<void> {
    const r = await call('POST', `${config.accountsUrl}/release`, { ref });
    if (r.status >= 300) throw new Error(`accounts release: ${r.status}`);
  },
  async metrics(): Promise<AccountsMetrics> {
    const r = await call<AccountsMetrics>('GET', `${config.accountsUrl}/metrics`);
    if (r.status !== 200) throw new Error(`accounts metrics: ${r.status}`);
    return r.body;
  },
};

// ---------- Proveedores ----------

export type CreateOutcome = 'ACK' | 'TRANSIENT' | 'TIMEOUT';

function providerUrl(p: ProviderId): string {
  return p === 'A' ? config.providerAUrl : config.providerBUrl;
}

export const providers = {
  async reset(p: ProviderId, seed: number, statusLagMs: number): Promise<void> {
    const r = await call('POST', `${providerUrl(p)}/admin/reset`, { seed, statusLagMs });
    if (r.status >= 300) throw new Error(`provider ${p} reset: ${r.status}`);
  },
  /** Crea el pago. 201/200 = ACK; 503/429 = no creado; timeout = incierto. */
  async create(p: ProviderId, clientRef: string, amount: number, channel: 'bulk' | 'individual'): Promise<CreateOutcome> {
    try {
      const r = await call('POST', `${providerUrl(p)}/payments`, { client_ref: clientRef, amount, channel }, config.providerTimeoutMs, {
        'idempotency-key': clientRef,
      });
      if (r.status === 200 || r.status === 201) return 'ACK';
      if (r.status === 503 || r.status === 429) return 'TRANSIENT';
      throw new Error(`provider ${p} create: estado inesperado ${r.status}`);
    } catch (e) {
      if (e instanceof HttpTimeoutError) return 'TIMEOUT';
      // Error de red sin respuesta: no sabemos si se creó.
      if (e instanceof TypeError) return 'TIMEOUT';
      throw e;
    }
  },
  /** Consulta de estado. true si el proveedor reporta el pago. */
  async exists(p: ProviderId, clientRef: string): Promise<boolean | 'ERROR'> {
    try {
      const r = await call('GET', `${providerUrl(p)}/payments?client_ref=${encodeURIComponent(clientRef)}`, undefined, config.providerTimeoutMs);
      if (r.status === 200) return true;
      if (r.status === 404) return false;
      return 'ERROR';
    } catch {
      return 'ERROR';
    }
  },
  async metrics(p: ProviderId): Promise<ProviderMetrics> {
    const r = await call<ProviderMetrics>('GET', `${providerUrl(p)}/metrics`);
    if (r.status !== 200) throw new Error(`provider ${p} metrics: ${r.status}`);
    return r.body;
  },
};
