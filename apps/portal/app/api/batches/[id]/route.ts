import { batchDetail } from '@poc/shared/application';
import { route, uuidParam } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async (_req, { id }) => batchDetail(uuidParam(id, 'id')));
