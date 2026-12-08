import { z } from 'zod';
import { AppError, generateBatches, uploadBatch, withBatchIdempotency } from '@poc/shared/application';
import { DEMO_COMPANIES, isDemoCompany, MAX_FILE_BYTES } from '@poc/shared/domain';
import { isValidIdempotencyKey } from '@poc/shared/infrastructure';
import { demoUser, intParam, jsonBody, route } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

const generateSchema = z.object({
  generate: z.object({
    count: z.number().int().min(1).max(4).default(2),
    invalidRows: z.number().int().min(0).max(1000).default(0),
    rows: z.number().int().min(1).max(50_000).optional(),
    eicar: z.boolean().default(false),
  }),
});

/**
 * Carga un CSV (multipart, campos "file" y "company") o genera lotes de ejemplo (JSON).
 * Acepta `Idempotency-Key`: repetir la solicitud devuelve los mismos lotes.
 */
export const POST = route<{ id: string }>(async (req, { id }) => {
  const runId = intParam(id, 'id');
  const user = demoUser(req);
  const rawKey = req.headers.get('idempotency-key');
  if (rawKey !== null && !isValidIdempotencyKey(rawKey)) throw new AppError('VALIDATION', 'Idempotency-Key inválida (8 a 128 caracteres [A-Za-z0-9_.:-])');
  const key = rawKey;
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('multipart/form-data')) {
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > MAX_FILE_BYTES + 64 * 1024) throw new AppError('TOO_LARGE', 'El archivo supera 10 MB');
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new AppError('VALIDATION', 'Falta el archivo (campo "file")');
    if (!file.name.toLowerCase().endsWith('.csv')) throw new AppError('VALIDATION', 'El archivo debe ser .csv');
    const company = form.get('company') ?? DEMO_COMPANIES[0];
    if (!isDemoCompany(company)) throw new AppError('VALIDATION', `Empresa inválida (${DEMO_COMPANIES.join(', ')})`);
    const content = Buffer.from(await file.arrayBuffer());
    const batches = await withBatchIdempotency(runId, key, async (k) => [await uploadBatch(runId, user, content, { company, idempotencyKey: k })]);
    return { batches };
  }
  const parsed = generateSchema.safeParse(await jsonBody(req));
  if (!parsed.success) throw new AppError('VALIDATION', parsed.error.issues.map((i) => i.message).join('; '));
  const g = parsed.data.generate;
  const batches = await withBatchIdempotency(runId, key, (k) =>
    generateBatches(runId, user, { count: g.count, invalidRows: g.invalidRows, rows: g.rows, eicar: g.eicar, idempotencyKey: k }),
  );
  return { batches };
});
