import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { waitHealthy, type Endpoints } from './clients';
import { CONTRACT_RPS, FUNDS_MODES, PROFILES, type FundsMode, type RunResult } from './domain';
import { runScenario } from './engine';
import { MemoryLimiter, RedisLimiter, type Limiter } from './limiter';
import { consoleSummary, markdownSummary } from './report';
import { startAccounts, startProvider } from './sims/services';

/**
 * npm run poc [-- --profile rapido|completo --seeds 42 --funds 1,0.7 --modes APPROVAL,JIT --out resultados]
 *
 * Corre la matriz modo × fondos × semilla, una corrida a la vez (para que no compitan por el cupo),
 * imprime el resumen y guarda los JSON y resumen.md en resultados/<perfil>-<fecha>/.
 * Si ACCOUNTS_URL y PROVIDER_*_URL no están definidas, arranca los dobles en este mismo proceso.
 * Si REDIS_URL está definida, el limitador es el token bucket en Redis; si no, en memoria.
 */
const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'rapido' },
    seeds: { type: 'string', default: '42' },
    funds: { type: 'string', default: '1,0.7' },
    modes: { type: 'string', default: 'APPROVAL,JIT' },
    out: { type: 'string', default: 'resultados' },
  },
});

const profile = PROFILES[values.profile];
if (!profile) throw new Error(`perfil desconocido: ${values.profile} (usa rapido o completo)`);
const seeds = values.seeds.includes('-')
  ? (([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(values.seeds.split('-').map(Number) as [number, number])
  : values.seeds.split(',').map(Number);
const funds = values.funds.split(',').map(Number);
const modes = values.modes.split(',') as FundsMode[];
for (const m of modes) if (!FUNDS_MODES.includes(m)) throw new Error(`modo desconocido: ${m}`);
for (const f of funds) if (!(f > 0 && f <= 1)) throw new Error(`fondos debe estar entre 0 y 1: ${f}`);
for (const s of seeds) if (!Number.isInteger(s)) throw new Error(`semilla inválida: ${s}`);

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
const limiterName = process.env.REDIS_URL ? 'token bucket en Redis (Lua)' : 'token bucket en memoria';
const startedAt = new Date().toISOString();
const dir = join(values.out, `${profile.name}-${startedAt.slice(0, 19).replaceAll(':', '-')}`);
mkdirSync(dir, { recursive: true });

console.log(`PoC reservar al aprobar vs. JIT · perfil ${profile.name} (${profile.batches} × ${profile.rowsPerBatch} filas, TTL ${profile.reservationTtlMs / 1000} s) · ${limiterName}`);
const results: RunResult[] = [];
for (const seed of seeds) {
  for (const f of funds) {
    for (const mode of modes) {
      console.log(`→ ${mode} · fondos ${Math.round(f * 100)} % · semilla ${seed}`);
      const r = await runScenario({ mode, profile, seed, fundsRatio: f, endpoints, limiter, onProgress: (m) => console.log(`  ${m}`) });
      results.push(r);
      writeFileSync(join(dir, `${mode.toLowerCase()}-fondos${Math.round(f * 100)}-semilla${seed}.json`), JSON.stringify(r, null, 2));
    }
  }
}

writeFileSync(join(dir, 'resumen.md'), markdownSummary(results, { profile: profile.name, limiter: limiterName, startedAt }));
console.log('\n' + consoleSummary(results));
console.log(`\nResultados en ${dir}/`);

await limiter.close();
await Promise.all(local.map((s) => new Promise((r) => s.close(r))));
process.exit(0);
