import { redis } from './clients';

/**
 * Idempotency-Key de la API (sección 9): Redis `SET NX` con 24 h de vida y respaldo en un índice único de la base.
 * - `new`: la clave no existía, el llamador ejecuta la operación y guarda el resultado con `rememberResult`.
 * - `done`: ya se ejecutó; se devuelve el resultado guardado.
 * - `in_progress`: otra solicitud con la misma clave está en curso.
 */
export type IdempotencyCheck<T> = { kind: 'new' } | { kind: 'done'; result: T } | { kind: 'in_progress' };

const TTL_S = 24 * 60 * 60;
const key = (scope: string, k: string) => `idem:${scope}:${k}`;

export async function beginIdempotent<T>(scope: string, k: string): Promise<IdempotencyCheck<T>> {
  const ok = await redis().set(key(scope, k), JSON.stringify({ state: 'in_progress' }), 'EX', TTL_S, 'NX');
  if (ok === 'OK') return { kind: 'new' };
  const raw = await redis().get(key(scope, k));
  const v = raw ? (JSON.parse(raw) as { state: string; result?: T }) : null;
  if (v?.state === 'done') return { kind: 'done', result: v.result as T };
  return { kind: 'in_progress' };
}

export async function rememberResult<T>(scope: string, k: string, result: T): Promise<void> {
  await redis().set(key(scope, k), JSON.stringify({ state: 'done', result }), 'EX', TTL_S);
}

export async function forgetIdempotent(scope: string, k: string): Promise<void> {
  await redis().del(key(scope, k));
}

/** Clave válida: 8 a 128 caracteres seguros. */
export function isValidIdempotencyKey(k: string | null): k is string {
  return typeof k === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(k);
}
