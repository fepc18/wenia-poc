import { AppError } from '@poc/shared/application';
import { db, repo } from '@poc/shared/infrastructure';
import { intParam, route } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async (_req, { id }) => {
  const runId = intParam(id, 'id');
  const run = await repo.getRun(db(), runId);
  if (!run) throw new AppError('NOT_FOUND', 'Corrida no encontrada');
  return { run, batches: await repo.listBatches(db(), runId) };
});
