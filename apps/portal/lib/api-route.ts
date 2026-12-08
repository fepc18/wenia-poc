import 'server-only';
import { NextResponse } from 'next/server';
import { AppError } from '@poc/shared/application';
import { isDemoUser, type DemoUser } from '@poc/shared/domain';
import { log } from '@poc/shared/infrastructure';

type Ctx<P> = { params: Promise<P> };

/** Envuelve un route handler: errores de aplicación con su código, el resto como 500 genérico. */
export function route<P = Record<string, never>>(fn: (req: Request, params: P) => Promise<unknown>) {
  return async (req: Request, ctx: Ctx<P>): Promise<Response> => {
    try {
      const out = await fn(req, await ctx.params);
      if (out instanceof Response) return out;
      return NextResponse.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) {
        return NextResponse.json({ error: { code: e.code, message: e.message } }, { status: e.httpStatus });
      }
      log('error', 'error no controlado en la API', { path: new URL(req.url).pathname, error: (e as Error).message });
      return NextResponse.json({ error: { code: 'INTERNAL', message: 'Error interno. Revisa los logs del portal.' } }, { status: 500 });
    }
  };
}

/** Usuario simulado (reemplaza a JWT en la PoC). */
export function demoUser(req: Request): DemoUser {
  const u = req.headers.get('x-demo-user');
  if (!isDemoUser(u)) throw new AppError('VALIDATION', 'Falta el usuario simulado (cabecera X-Demo-User: ana, luis o carla)');
  return u;
}

export function intParam(v: string, name: string): number {
  const n = Number.parseInt(v, 10);
  if (!Number.isInteger(n) || n <= 0 || String(n) !== v) throw new AppError('VALIDATION', `${name} inválido`);
  return n;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(v: string, name: string): string {
  if (!UUID.test(v)) throw new AppError('VALIDATION', `${name} inválido`);
  return v;
}

export async function jsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new AppError('VALIDATION', 'El cuerpo debe ser JSON válido');
  }
}
