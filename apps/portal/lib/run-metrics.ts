import 'server-only';
import { AppError, collectMetrics } from '@poc/shared/application';
import { evaluateCriteria, type Criterion, type RunMetrics } from '@poc/shared/domain';
import { db, repo } from '@poc/shared/infrastructure';

/** Métricas en vivo si la corrida está activa; el snapshot guardado si ya terminó. */
export async function metricsFor(runId: number): Promise<{ metrics: RunMetrics; criteria: Criterion[]; snapshot: boolean }> {
  const run = await repo.getRun(db(), runId);
  if (!run) throw new AppError('NOT_FOUND', 'Corrida no encontrada');
  const saved = run.results as { metrics?: RunMetrics; criteria?: Criterion[] } | null;
  if (run.status === 'FINISHED' && saved?.metrics && saved.criteria) {
    return { metrics: saved.metrics, criteria: saved.criteria, snapshot: true };
  }
  const metrics = await collectMetrics(run);
  return { metrics, criteria: evaluateCriteria(metrics), snapshot: false };
}
