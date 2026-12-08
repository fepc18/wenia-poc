import type { IndividualSummary, ProviderMetrics, RunMetrics } from '../domain/criteria';
import type { InstructionState, ProviderId, Run } from '../domain/types';
import { PROVIDERS } from '../domain/types';
import { PENDING_STATES } from '../domain/state-machine';
import { db, redis } from '../infrastructure/clients';
import * as repo from '../infrastructure/repo';
import { accounts, providers } from '../infrastructure/sims-client';
import { gateway } from '../infrastructure/gateway-client';

export function individualKey(runId: number): string {
  return `run:${runId}:individual`;
}

/**
 * Reúne las métricas de una corrida desde MySQL, Accounts, los proveedores, el Gateway y Redis.
 * Si un doble no responde, su sección queda en null y el resto sigue.
 */
export async function collectMetrics(run: Run, finishing = false): Promise<RunMetrics> {
  const [counts, lastResolved, acc, provA, provB, ind, gw, outbox, companies] = await Promise.all([
    repo.stateCounts(db(), { runId: run.id }),
    repo.lastResolvedAt(db(), run.id),
    accounts.metrics().catch(() => null),
    providers.metrics('A').catch(() => null),
    providers.metrics('B').catch(() => null),
    redis().get(individualKey(run.id)).catch(() => null),
    gateway.metrics().catch(() => null),
    repo.outboxCounts(db(), run.id),
    repo.companyProgress(db(), run.id),
  ]);

  const totals: Partial<Record<InstructionState, number>> = {};
  let total = 0;
  for (const p of PROVIDERS) {
    for (const [state, n] of Object.entries(counts[p]) as [InstructionState, number][]) {
      totals[state] = (totals[state] ?? 0) + n;
      total += n;
    }
  }
  const pending = PENDING_STATES.reduce((s, st) => s + (totals[st] ?? 0), 0) + (totals.PENDING_APPROVAL ?? 0);
  const provs: Partial<Record<ProviderId, ProviderMetrics>> = {};
  if (provA) provs.A = provA;
  if (provB) provs.B = provB;

  const startedMs = run.startedAt ? Date.parse(run.startedAt) : null;
  const bulkDurationS = startedMs && lastResolved ? Math.round((Date.parse(lastResolved) - startedMs) / 100) / 10 : null;

  return {
    runId: run.id,
    strategy: { preset: run.preset, fundsMode: run.fundsMode, lanesMode: run.lanesMode, uncertainPolicy: run.uncertainPolicy },
    initialBalance: run.initialBalance,
    counts,
    totals,
    instructionsTotal: total,
    pending,
    accounts: acc,
    providers: provs,
    individual: ind ? (JSON.parse(ind) as IndividualSummary) : null,
    gateway: gw,
    outbox,
    companies,
    startedAt: run.startedAt,
    bulkFinishedAt: lastResolved,
    bulkDurationS,
    finished: finishing || run.status === 'FINISHED',
  };
}

/** Resultado con el mismo formato que la simulación en Python (resultados/*.json). */
export function toPythonLikeResult(m: RunMetrics): Record<string, unknown> {
  return {
    escenario: `${m.strategy.preset} (${m.strategy.fundsMode}, ${m.strategy.lanesMode}, ${m.strategy.uncertainPolicy})`,
    enviados: m.totals.SUBMITTED ?? 0,
    sin_fondos: m.totals.REJECTED_NO_FUNDS ?? 0,
    revision_manual: m.totals.MANUAL_REVIEW ?? 0,
    cupos_de_envio_vencidos: m.gateway?.slotsExpired ?? null,
    reservas_vencidas: m.accounts?.expired ?? null,
    pagos_duplicados_en_proveedor: (m.providers.A?.duplicates ?? 0) + (m.providers.B?.duplicates ?? 0),
    pagos_ejecutados_sin_debito: m.accounts?.confirmExpired ?? null,
    saldo_disponible_minimo: m.accounts?.minAvailable ?? null,
    rps_max_A: m.providers.A?.maxRps ?? null,
    rps_max_B: m.providers.B?.maxRps ?? null,
    respuestas_429: (m.providers.A?.rejected429 ?? 0) + (m.providers.B?.rejected429 ?? 0),
    espera_individual_p95_s: m.individual ? m.individual.p95Ms / 1000 : null,
    espera_individual_max_s: m.individual ? m.individual.maxMs / 1000 : null,
    duracion_envio_masivo_min: m.bulkDurationS === null ? null : Math.round((m.bulkDurationS / 60) * 10) / 10,
  };
}
