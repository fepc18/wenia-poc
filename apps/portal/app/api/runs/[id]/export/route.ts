import { toPythonLikeResult } from '@poc/shared/application';
import { intParam, route } from '@/lib/api-route';
import { metricsFor } from '@/lib/run-metrics';

export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async (_req, { id }) => {
  const runId = intParam(id, 'id');
  const { metrics, criteria } = await metricsFor(runId);
  const body = JSON.stringify({ resultado: toPythonLikeResult(metrics), criterios: criteria, metricas: metrics }, null, 2);
  return new Response(body, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="corrida-${runId}-${metrics.strategy.preset}.json"`,
    },
  });
});
