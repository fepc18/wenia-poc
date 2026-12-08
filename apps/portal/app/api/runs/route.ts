import { createRun } from '@poc/shared/application';
import { db, repo } from '@poc/shared/infrastructure';
import { jsonBody, route } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

export const GET = route(async () => ({ runs: await repo.listRuns(db()) }));

export const POST = route(async (req) => ({ run: await createRun((await jsonBody(req)) as Parameters<typeof createRun>[0]) }));
