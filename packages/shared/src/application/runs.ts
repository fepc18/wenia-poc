import { z } from 'zod';
import { PRESETS, TIME_PROFILES } from '../domain/presets';
import type { PresetId, Run, RunStrategy } from '../domain/types';
import { PROVIDERS } from '../domain/types';
import { db, redis } from '../infrastructure/clients';
import * as repo from '../infrastructure/repo';
import { accounts, providers } from '../infrastructure/sims-client';
import { gateway } from '../infrastructure/gateway-client';
import { AppError } from './errors';
import { collectMetrics, individualKey } from './metrics';
import { evaluateCriteria } from '../domain/criteria';

export const createRunSchema = z.object({
  preset: z.enum(['E1', 'E2', 'E3', 'E4', 'CUSTOM']),
  custom: z
    .object({
      fundsMode: z.enum(['JIT', 'APPROVAL']),
      lanesMode: z.enum(['PRIORITY', 'FIFO']),
      uncertainPolicy: z.enum(['NAIVE_RETRY', 'QUERY_NO_HOLD', 'QUERY_HOLD_DEBIT']),
    })
    .optional(),
  timeProfile: z.enum(['demo', 'full']).default('demo'),
  balanceRatio: z.number().min(0.05).max(2).default(1),
  seed: z.number().int().min(1).max(1_000_000).default(42),
  individualTraffic: z.boolean().default(true),
});

export type CreateRunInput = z.input<typeof createRunSchema>;

/** Crea una corrida y reinicia los dobles y el Gateway (cupos y cuota local) para que las métricas no se mezclen. */
export async function createRun(input: CreateRunInput): Promise<Run> {
  const parsed = createRunSchema.safeParse(input);
  if (!parsed.success) throw new AppError('VALIDATION', parsed.error.issues.map((i) => i.message).join('; '));
  const p = parsed.data;
  let strategy: RunStrategy;
  if (p.preset === 'CUSTOM') {
    if (!p.custom) throw new AppError('VALIDATION', 'La configuración personalizada requiere fondos, carriles y política de incertidumbre');
    strategy = p.custom;
  } else {
    const { fundsMode, lanesMode, uncertainPolicy } = PRESETS[p.preset];
    strategy = { fundsMode, lanesMode, uncertainPolicy };
  }
  const profile = TIME_PROFILES[p.timeProfile];
  const plannedTotal = profile.batches * profile.rowsPerBatch * profile.amountPerRow;
  const initialBalance = Math.round(plannedTotal * p.balanceRatio);

  if (await repo.getActiveRun(db())) {
    throw new AppError('CONFLICT', 'Ya hay una corrida activa. Finalízala antes de crear otra.');
  }
  try {
    await accounts.reset(initialBalance, profile.reservationTtlMs);
    await Promise.all(PROVIDERS.map((prov) => providers.reset(prov, p.seed + (prov === 'A' ? 0 : 1), prov === 'B' ? profile.bStatusLagMs : 0)));
    await gateway.reset();
  } catch (e) {
    throw new AppError('DEPENDENCY', `No se pudo reiniciar los simuladores: ${(e as Error).message}`);
  }

  try {
    const run = await repo.insertRun(db(), {
      preset: p.preset as PresetId,
      ...strategy,
      timeProfile: profile,
      balanceRatio: p.balanceRatio,
      initialBalance,
      seed: p.seed,
      individualTraffic: p.individualTraffic,
    });
    await redis().del(individualKey(run.id));
    return run;
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new AppError('CONFLICT', 'Ya hay una corrida activa. Finalízala antes de crear otra.');
    }
    throw e;
  }
}

/** Cierra la corrida guardando el snapshot de métricas y criterios. */
export async function finishRunNow(runId: number): Promise<void> {
  const run = await repo.getRun(db(), runId);
  if (!run) throw new AppError('NOT_FOUND', 'Corrida no encontrada');
  if (run.status !== 'ACTIVE') throw new AppError('CONFLICT', 'La corrida ya terminó');
  const metrics = await collectMetrics(run, true);
  await repo.finishRun(db(), runId, { metrics, criteria: evaluateCriteria(metrics) });
}
