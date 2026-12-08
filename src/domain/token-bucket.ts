/**
 * Token bucket puro (el mismo algoritmo que corre en Redis con Lua).
 * Devuelve el nuevo estado y cuántos ms hay que esperar (0 = token concedido).
 */
export interface BucketState {
  tokens: number;
  ts: number;
}

export function takeToken(
  state: BucketState | undefined,
  nowMs: number,
  ratePerSec: number,
  capacity: number,
): { state: BucketState; waitMs: number } {
  const prev = state ?? { tokens: capacity, ts: nowMs };
  const elapsed = Math.max(0, nowMs - prev.ts);
  const tokens = Math.min(capacity, prev.tokens + (elapsed * ratePerSec) / 1000);
  if (tokens >= 1) return { state: { tokens: tokens - 1, ts: nowMs }, waitMs: 0 };
  return { state: { tokens, ts: nowMs }, waitMs: Math.max(1, Math.ceil(((1 - tokens) * 1000) / ratePerSec)) };
}
