import { finishRunNow } from '@poc/shared/application';
import { intParam, route } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

export const POST = route<{ id: string }>(async (_req, { id }) => {
  await finishRunNow(intParam(id, 'id'));
  return { ok: true };
});
