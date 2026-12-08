import { createServer, type IncomingMessage, type Server } from 'node:http';

export interface HttpResult {
  status: number;
  body?: unknown;
  /** Si se indica, el cuerpo se envía tal cual (texto); si no, como JSON. */
  contentType?: string;
}
export type Handler = (method: string, path: string, body: unknown) => Promise<HttpResult> | HttpResult;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Servidor HTTP JSON mínimo. Devuelve el servidor ya escuchando (port 0 = puerto libre). */
export function serve(port: number, handler: Handler): Promise<Server> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://local');
      const out = await handler(req.method ?? 'GET', url.pathname, await readJson(req));
      if (out.contentType) {
        res.writeHead(out.status, { 'content-type': out.contentType });
        res.end(String(out.body ?? ''));
        return;
      }
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(out.body === undefined ? '' : JSON.stringify(out.body));
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  server.keepAliveTimeout = 65_000;
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server)));
}
