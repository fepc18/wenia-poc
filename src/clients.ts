import type { AccountsMetrics, ProviderId, ProviderMetrics } from './domain';

export interface Endpoints {
  accounts: string;
  providers: Record<ProviderId, string>;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

export function accountsClient(base: string) {
  return {
    async reset(balance: number, ttlMs: number) {
      await call('POST', `${base}/admin/reset`, { balance, ttlMs });
    },
    async reserve(ref: string, amount: number): Promise<'RESERVED' | 'ALREADY_RESERVED' | 'ALREADY_DEBITED' | 'INSUFFICIENT_FUNDS'> {
      const r = await call<{ status: 'RESERVED' | 'ALREADY_RESERVED' | 'ALREADY_DEBITED' | 'INSUFFICIENT_FUNDS' }>('POST', `${base}/reserve`, { ref, amount });
      return r.body.status;
    },
    async reserveBatch(items: { ref: string; amount: number }[]) {
      return (await call<{ reserved: string[]; rejected: string[] }>('POST', `${base}/reserve-batch`, { items })).body;
    },
    async confirm(ref: string): Promise<'DEBITED' | 'ALREADY_DEBITED' | 'RESERVATION_EXPIRED'> {
      return (await call<{ status: 'DEBITED' | 'ALREADY_DEBITED' | 'RESERVATION_EXPIRED' }>('POST', `${base}/confirm`, { ref })).body.status;
    },
    async metrics() {
      return (await call<AccountsMetrics>('GET', `${base}/metrics`)).body;
    },
  };
}

export function providerClient(base: string) {
  return {
    async reset() {
      await call('POST', `${base}/admin/reset`, {});
    },
    async createPayment(ref: string, amount: number): Promise<'CREATED' | 'RATE_LIMITED'> {
      const r = await call('POST', `${base}/payments`, { client_ref: ref, amount });
      if (r.status === 201) return 'CREATED';
      if (r.status === 429) return 'RATE_LIMITED';
      throw new Error(`respuesta inesperada del proveedor: ${r.status}`);
    },
    async metrics() {
      return (await call<ProviderMetrics>('GET', `${base}/metrics`)).body;
    },
  };
}

export async function waitHealthy(urls: string[], timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (const u of urls) {
    for (;;) {
      try {
        if ((await fetch(`${u}/health`, { signal: AbortSignal.timeout(1_000) })).ok) break;
      } catch {
        /* todavía arrancando */
      }
      if (Date.now() > deadline) throw new Error(`${u} no responde`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
