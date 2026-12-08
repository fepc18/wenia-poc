import type { Server } from 'node:http';
import { PROVIDER_LATENCY_MS, type ProviderId } from '../domain';
import { AccountsSim } from './accounts';
import { serve } from './http';
import { ProviderSim } from './provider';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function obj(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') throw new Error('cuerpo JSON requerido');
  return body as Record<string, unknown>;
}
function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 64) throw new Error(`${name} inválido`);
  return v;
}
function int(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`${name} inválido`);
  return v;
}

/** Accounts por HTTP: /admin/reset, /reserve, /reserve-batch, /confirm, /release, /metrics. */
export async function startAccounts(port: number): Promise<Server> {
  const acc = new AccountsSim();
  const sweeper = setInterval(() => acc.sweep(), 250);
  sweeper.unref();
  return serve(port, (method, path, body) => {
    if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
    if (method === 'GET' && path === '/metrics') return { status: 200, body: acc.metrics() };
    const b = method === 'POST' ? obj(body) : {};
    if (method === 'POST' && path === '/admin/reset') {
      acc.reset(int(b.balance, 'balance'), int(b.ttlMs, 'ttlMs'));
      return { status: 204 };
    }
    if (method === 'POST' && path === '/reserve') {
      const status = acc.reserve(str(b.ref, 'ref'), int(b.amount, 'amount'));
      return { status: status === 'INSUFFICIENT_FUNDS' ? 409 : 200, body: { status } };
    }
    if (method === 'POST' && path === '/reserve-batch') {
      if (!Array.isArray(b.items) || b.items.length > 5_000) throw new Error('items inválido');
      const items = b.items.map((i) => ({ ref: str(obj(i).ref, 'ref'), amount: int(obj(i).amount, 'amount') }));
      return { status: 200, body: acc.reserveBatch(items) };
    }
    if (method === 'POST' && path === '/confirm') {
      const status = acc.confirm(str(b.ref, 'ref'));
      return { status: status === 'RESERVATION_EXPIRED' ? 410 : 200, body: { status } };
    }
    if (method === 'POST' && path === '/release') {
      acc.release(str(b.ref, 'ref'));
      return { status: 200, body: {} };
    }
    return { status: 404, body: { error: 'ruta no encontrada' } };
  });
}

/** Proveedor por HTTP: /admin/reset, /payments, /metrics. Latencia uniforme de un proveedor sano. */
export async function startProvider(name: ProviderId, limit: number, port: number): Promise<Server> {
  const p = new ProviderSim(name, limit);
  return serve(port, async (method, path, body) => {
    if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
    if (method === 'GET' && path === '/metrics') return { status: 200, body: p.metrics() };
    if (method === 'POST' && path === '/admin/reset') {
      p.reset();
      return { status: 204 };
    }
    if (method === 'POST' && path === '/payments') {
      const ref = str(obj(body).client_ref, 'client_ref');
      // El cupo se cuenta al llegar la petición, como en un API gateway del proveedor.
      const r = p.createPayment(ref);
      await sleep(PROVIDER_LATENCY_MS.min + Math.random() * (PROVIDER_LATENCY_MS.max - PROVIDER_LATENCY_MS.min));
      return r === 'CREATED' ? { status: 201, body: { id: ref, status: 'RECEIVED' } } : { status: 429, body: { error: 'RATE_LIMITED' } };
    }
    return { status: 404, body: { error: 'ruta no encontrada' } };
  });
}
