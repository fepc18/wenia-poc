import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FUNDS_MODES, PROFILES, allPass, evaluate, verdict, type Criterion, type FundsMode, type RunResult, type Sample } from '../domain';
import { runScenario } from '../engine';
import { markdownSummary } from '../report';
import { parseSeeds, prepareEnvironment } from '../setup';
import { serve } from '../sims/http';

/**
 * Interfaz web de la PoC: http://localhost:3001
 * Lanza la matriz estrategia × fondos × semilla, muestra el avance en vivo y el resultado.
 * Una ejecución a la vez (las corridas comparten el cupo de los proveedores).
 */
interface RunView {
  key: string;
  mode: FundsMode;
  fundsRatio: number;
  seed: number;
  status: 'pending' | 'running' | 'done';
  total: number;
  timeline: Sample[];
  result?: Omit<RunResult, 'timeline'>;
  criteria?: Criterion[];
  pass?: boolean;
}

interface Session {
  status: 'running' | 'done' | 'stopped' | 'error';
  params: { profile: string; seeds: number[]; funds: number[]; modes: FundsMode[] };
  startedAt: string;
  finishedAt?: string;
  outDir?: string;
  stopRequested: boolean;
  runs: RunView[];
  verdict?: { confirmed: boolean; reasons: string[] };
  error?: string;
}

const PROFILE_LABELS: Record<string, string> = {
  prueba: 'Prueba: 2 × 100 filas, TTL 1,5 s (~4 s por corrida)',
  rapido: 'Rápido: 2 × 2.000 filas, TTL 30 s (~70 s por corrida)',
  completo: 'Completo, caso real: 2 × 50.000 filas, TTL 15 min (~30 min por corrida)',
};

const env = await prepareEnvironment();
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const outRoot = process.env.RESULTS_DIR ?? 'resultados';
let session: Session | undefined;

function parseBody(body: unknown): Session['params'] {
  const b = (body ?? {}) as Record<string, unknown>;
  const profile = typeof b.profile === 'string' && PROFILES[b.profile] ? b.profile : undefined;
  if (!profile) throw new Error('perfil inválido');
  const seeds = parseSeeds(typeof b.seeds === 'string' ? b.seeds.trim() : '42');
  const funds = Array.isArray(b.funds) ? b.funds.map(Number) : [];
  if (funds.length === 0 || funds.some((f) => !(f > 0 && f <= 1))) throw new Error('elige al menos un nivel de fondos entre 0 y 100 %');
  const modes = Array.isArray(b.modes) ? (b.modes as FundsMode[]) : [];
  if (modes.length === 0 || modes.some((m) => !FUNDS_MODES.includes(m))) throw new Error('elige al menos una estrategia');
  if (seeds.length * funds.length * modes.length > 40) throw new Error('máximo 40 corridas por ejecución');
  return { profile, seeds, funds: [...new Set(funds)], modes: [...new Set(modes)] };
}

async function execute(s: Session): Promise<void> {
  const profile = PROFILES[s.params.profile]!;
  const dir = join(outRoot, `${profile.name}-${s.startedAt.slice(0, 19).replaceAll(':', '-')}`);
  mkdirSync(dir, { recursive: true });
  s.outDir = dir;
  const results: RunResult[] = [];
  try {
    for (const run of s.runs) {
      if (s.stopRequested) break;
      run.status = 'running';
      const r = await runScenario({
        mode: run.mode,
        profile,
        seed: run.seed,
        fundsRatio: run.fundsRatio,
        endpoints: env.endpoints,
        limiter: env.limiter,
        onSample: (sample, total) => {
          run.total = total;
          run.timeline.push(sample);
        },
      });
      results.push(r);
      writeFileSync(join(dir, `${r.mode.toLowerCase()}-fondos${Math.round(r.fundsRatio * 100)}-semilla${r.seed}.json`), JSON.stringify(r, null, 2));
      const { timeline, ...rest } = r;
      run.timeline = timeline;
      run.result = rest;
      run.criteria = evaluate(r);
      run.pass = allPass(run.criteria);
      run.status = 'done';
    }
    if (results.length > 0) {
      writeFileSync(join(dir, 'resumen.md'), markdownSummary(results, { profile: profile.name, limiter: env.limiterName, startedAt: s.startedAt }));
      s.verdict = verdict(results);
    }
    s.status = s.stopRequested ? 'stopped' : 'done';
  } catch (e) {
    s.status = 'error';
    s.error = (e as Error).message;
    console.error(JSON.stringify({ msg: 'error en la ejecución', error: s.error }));
  } finally {
    s.finishedAt = new Date().toISOString();
  }
}

const port = Number.parseInt(process.env.PORT ?? '3001', 10);
await serve(port, (method, path, body) => {
  if (method === 'GET' && (path === '/' || path === '/index.html')) return { status: 200, body: html, contentType: 'text/html; charset=utf-8' };
  if (method === 'GET' && path === '/api/config') {
    return {
      status: 200,
      body: {
        limiter: env.limiterName,
        profiles: ['prueba', 'rapido', 'completo'].map((name) => ({ name, label: PROFILE_LABELS[name] })),
        defaults: { profile: 'rapido', seeds: '42', funds: [1, 0.7], modes: ['APPROVAL', 'JIT'] },
      },
    };
  }
  if (method === 'GET' && path === '/api/state') return { status: 200, body: session ? { ...session } : null };
  if (method === 'POST' && path === '/api/runs') {
    if (session?.status === 'running') return { status: 409, body: { error: 'Ya hay una ejecución en curso.' } };
    let params: Session['params'];
    try {
      params = parseBody(body);
    } catch (e) {
      return { status: 400, body: { error: (e as Error).message } };
    }
    const runs: RunView[] = [];
    for (const seed of params.seeds)
      for (const f of params.funds)
        for (const mode of params.modes)
          runs.push({ key: `${mode}-${f}-${seed}`, mode, fundsRatio: f, seed, status: 'pending', total: 0, timeline: [] });
    session = { status: 'running', params, startedAt: new Date().toISOString(), stopRequested: false, runs };
    void execute(session);
    return { status: 202, body: { ok: true } };
  }
  if (method === 'POST' && path === '/api/stop') {
    if (session?.status !== 'running') return { status: 409, body: { error: 'No hay una ejecución en curso.' } };
    session.stopRequested = true;
    return { status: 202, body: { ok: true } };
  }
  return { status: 404, body: { error: 'ruta no encontrada' } };
});
console.log(`Interfaz de la PoC en http://localhost:${port} · ${env.limiterName}`);
