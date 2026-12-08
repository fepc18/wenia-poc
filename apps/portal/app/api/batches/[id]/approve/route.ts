import { approveBatch } from '@poc/shared/application';
import { demoUser, route, uuidParam } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

export const POST = route<{ id: string }>(async (req, { id }) => approveBatch(uuidParam(id, 'id'), demoUser(req)));
