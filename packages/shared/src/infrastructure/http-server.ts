// Servidor HTTP mínimo sin dependencias, compartido por los dobles y el Provider Gateway.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export type Handler = (req: { method: string; path: string; query: URLSearchParams; body: unknown; headers: IncomingMessage['headers'] }) =>
  Promise<{ status: number; body?: unknown }> | { status: number; body?: unknown };

const MAX_BODY = 5 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = c as Buffer;
    size += b.length;
    if (size > MAX_BODY) throw new Error('payload demasiado grande');
    chunks.push(b);
  }
  if (size === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) }).end(json);
}

/** Servidor HTTP mínimo: JSON de entrada y salida, 400 ante errores de validación. */
export function serve(port: number, name: string, handler: Handler): void {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const body = await readBody(req);
      const out = await handler({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body, headers: req.headers });
      send(res, out.status, out.body);
    } catch (e) {
      send(res, 400, { error: { code: 'BAD_REQUEST', message: (e as Error).message.slice(0, 200) } });
    }
  });
  server.keepAliveTimeout = 65_000;
  server.listen(port, () => console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', msg: `${name} escuchando`, port })));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
