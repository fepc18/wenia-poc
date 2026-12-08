import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { waitHealthy, type Endpoints } from './clients';
import { CONTRACT_RPS } from './domain';
import { MemoryLimiter, RedisLimiter, type Limiter } from './limiter';
import { startAccounts, startProvider } from './sims/services';

export interface Environment {
  endpoints: Endpoints;
  limiter: Limiter;
  limiterName: string;
  close(): Promise<void>;
}

/**
 * Dobles y limitador para correr la PoC.
 * Si ACCOUNTS_URL y PROVIDER_*_URL están definidas, usa esos servicios (docker compose);
 * si no, arranca los dobles en este mismo proceso. Con REDIS_URL el limitador es el token
 * bucket en Redis; sin ella, en memoria.
 */
export async function prepareEnvironment(): Promise<Environment> {
  const local: Server[] = [];
  let endpoints: Endpoints;
  if (process.env.ACCOUNTS_URL && process.env.PROVIDER_A_URL && process.env.PROVIDER_B_URL) {
    endpoints = { accounts: process.env.ACCOUNTS_URL, providers: { A: process.env.PROVIDER_A_URL, B: process.env.PROVIDER_B_URL } };
  } else {
    const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const [acc, a, b] = await Promise.all([startAccounts(0), startProvider('A', CONTRACT_RPS.A, 0), startProvider('B', CONTRACT_RPS.B, 0)]);
    local.push(acc, a, b);
    endpoints = { accounts: url(acc), providers: { A: url(a), B: url(b) } };
  }
  await waitHealthy([endpoints.accounts, endpoints.providers.A, endpoints.providers.B]);
  const limiter: Limiter = process.env.REDIS_URL ? new RedisLimiter(process.env.REDIS_URL) : new MemoryLimiter();
  return {
    endpoints,
    limiter,
    limiterName: process.env.REDIS_URL ? 'token bucket en Redis (Lua)' : 'token bucket en memoria',
    async close() {
      await limiter.close();
      for (const s of local) s.closeAllConnections();
      await Promise.all(local.map((s) => new Promise((r) => s.close(r))));
    },
  };
}

/** "42" → [42]; "1-5" → [1..5]; "1,7" → [1, 7]. */
export function parseSeeds(text: string): number[] {
  const seeds = text.includes('-')
    ? (([a, b]) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i))(text.split('-').map(Number) as [number, number])
    : text.split(',').map(Number);
  if (seeds.length === 0 || seeds.length > 20 || seeds.some((s) => !Number.isInteger(s) || s < 0)) throw new Error(`semillas inválidas: ${text}`);
  return seeds;
}
