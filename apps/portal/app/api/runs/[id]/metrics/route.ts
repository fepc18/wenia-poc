import { intParam, route } from '@/lib/api-route';
import { metricsFor } from '@/lib/run-metrics';

export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async (_req, { id }) => metricsFor(intParam(id, 'id')));
