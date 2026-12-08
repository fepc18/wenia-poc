import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FUNDS_MODES, PROFILES, type FundsMode, type RunResult } from './domain';
import { runScenario } from './engine';
import { consoleSummary, markdownSummary } from './report';
import { parseSeeds, prepareEnvironment } from './setup';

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
const seeds = parseSeeds(values.seeds);
const funds = values.funds.split(',').map(Number);
const modes = values.modes.split(',') as FundsMode[];
for (const m of modes) if (!FUNDS_MODES.includes(m)) throw new Error(`modo desconocido: ${m}`);
for (const f of funds) if (!(f > 0 && f <= 1)) throw new Error(`fondos debe estar entre 0 y 1: ${f}`);

const env = await prepareEnvironment();
const { endpoints, limiter, limiterName } = env;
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

await env.close();
process.exit(0);
