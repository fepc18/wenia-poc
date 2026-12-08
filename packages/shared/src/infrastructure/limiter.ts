import type { Redis } from 'ioredis';
import type { LanesMode, ProviderId } from '../domain/types';
import { limiterParams, localFallbackParams, type LimiterParams } from '../domain/presets';

export type Lane = 'priority' | 'bulk';

/**
 * Token bucket distribuido con carriles. Un solo reloj (TIME de Redis) para todos los procesos.
 * Devuelve 0 si concedió el token, o los ms a esperar antes de reintentar.
 */
const SCRIPT = `
local lane = ARGV[1]
local gRate = tonumber(ARGV[2]); local gCap = tonumber(ARGV[3])
local bRate = tonumber(ARGV[4]); local bCap = tonumber(ARGV[5])
local reserve = tonumber(ARGV[6])
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local function load(key, rate, cap)
  local v = redis.call('HMGET', key, 'tokens', 'ts')
  local tokens = tonumber(v[1]); local ts = tonumber(v[2])
  if tokens == nil then tokens = cap end
  if ts == nil then ts = now end
  return math.min(cap, tokens + math.max(0, now - ts) * rate / 1000)
end
local function save(key, tokens)
  redis.call('HSET', key, 'tokens', tostring(tokens), 'ts', tostring(now))
  redis.call('PEXPIRE', key, 120000)
end

local g = load(KEYS[1], gRate, gCap)
if lane == 'priority' then
  if g >= 1 then save(KEYS[1], g - 1); return 0 end
  save(KEYS[1], g)
  return math.max(1, math.ceil((1 - g) * 1000 / gRate))
end

local b = load(KEYS[2], bRate, bCap)
local need = 1 + reserve
if g >= need and b >= 1 then
  save(KEYS[1], g - 1); save(KEYS[2], b - 1)
  return 0
end
save(KEYS[1], g); save(KEYS[2], b)
local waitG = 0
if g < need then waitG = math.ceil((need - g) * 1000 / gRate) end
local waitB = 0
if b < 1 then waitB = math.ceil((1 - b) * 1000 / bRate) end
return math.max(1, waitG, waitB)
`;

type RedisWithLimiter = Redis & {
  pocAcquire(globalKey: string, bulkKey: string, ...args: (string | number)[]): Promise<number>;
};

function withScript(r: Redis): RedisWithLimiter {
  const rr = r as RedisWithLimiter;
  if (typeof rr.pocAcquire !== 'function') {
    r.defineCommand('pocAcquire', { numberOfKeys: 2, lua: SCRIPT });
  }
  return rr;
}

export function limiterKeys(runId: number, provider: ProviderId): { global: string; bulk: string } {
  return { global: `tb:${runId}:${provider}:global`, bulk: `tb:${runId}:${provider}:bulk` };
}

export async function tryAcquire(r: Redis, runId: number, provider: ProviderId, lane: Lane, lanes: LanesMode): Promise<number> {
  const p = limiterParams(provider, lanes);
  const k = limiterKeys(runId, provider);
  return withScript(r).pocAcquire(k.global, k.bulk, lane, p.globalRate, p.globalCapacity, p.bulkRate, p.bulkCapacity, p.priorityReserve);
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/** Espera hasta obtener un token. Devuelve los ms esperados. */
export async function acquire(r: Redis, runId: number, provider: ProviderId, lane: Lane, lanes: LanesMode): Promise<number> {
  const start = Date.now();
  for (;;) {
    const wait = await tryAcquire(r, runId, provider, lane, lanes);
    if (wait === 0) return Date.now() - start;
    // Jitter pequeño para que los workers no despierten en bloque.
    await sleep(wait + Math.floor(Math.random() * 3));
  }
}

/**
 * Cuota local por pod del Gateway cuando Redis no responde (sección 7.2 del documento):
 * mismo algoritmo de carriles, con tasa = cupo ÷ réplicas máximas. Nunca supera el límite.
 */
export class LocalLimiter {
  private buckets = new Map<string, { g: number; b: number; ts: number }>();

  constructor(private readonly maxReplicas: number) {}

  reset(): void {
    this.buckets.clear();
  }

  tryAcquire(runId: number, provider: ProviderId, lane: Lane, lanes: LanesMode, now = Date.now()): number {
    const p: LimiterParams = localFallbackParams(provider, lanes, this.maxReplicas);
    const key = `${runId}:${provider}`;
    const cur = this.buckets.get(key) ?? { g: p.globalCapacity, b: p.bulkCapacity, ts: now };
    const dt = Math.max(0, now - cur.ts);
    const g = Math.min(p.globalCapacity, cur.g + (dt * p.globalRate) / 1000);
    const b = Math.min(p.bulkCapacity, cur.b + (dt * p.bulkRate) / 1000);
    if (lane === 'priority') {
      if (g >= 1) {
        this.buckets.set(key, { g: g - 1, b, ts: now });
        return 0;
      }
      this.buckets.set(key, { g, b, ts: now });
      return Math.max(1, Math.ceil(((1 - g) * 1000) / p.globalRate));
    }
    const need = 1 + p.priorityReserve;
    if (g >= need && b >= 1) {
      this.buckets.set(key, { g: g - 1, b: b - 1, ts: now });
      return 0;
    }
    this.buckets.set(key, { g, b, ts: now });
    const waitG = g < need ? Math.ceil(((need - g) * 1000) / p.globalRate) : 0;
    const waitB = b < 1 ? Math.ceil(((1 - b) * 1000) / p.bulkRate) : 0;
    return Math.max(1, waitG, waitB);
  }
}
