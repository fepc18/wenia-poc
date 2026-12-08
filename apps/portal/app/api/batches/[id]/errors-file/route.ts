import { batchErrorsFile } from '@poc/shared/application';
import { route, uuidParam } from '@/lib/api-route';

export const dynamic = 'force-dynamic';

/** Descarga el reporte de errores por fila del bucket de resultados (en AWS: URL prefirmada de S3). */
export const GET = route<{ id: string }>(async (_req, { id }) => {
  const f = await batchErrorsFile(uuidParam(id, 'id'));
  return new Response(f.body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${f.filename}"`,
    },
  });
});
