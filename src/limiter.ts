import { Redis } from 'ioredis';
import { LIMITER, takeToken, type BucketState, type ProviderId } from './domain';

/** Limitador global por proveedor: devuelve cuando hay un token (un envío permitido). */
export interface Limiter {
  acquire(provider: ProviderId): Promise<void>;
  reset(runKey: string): Promise<void>;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Token bucket en Redis con Lua: un solo reloj (TIME de Redis) y una operación atómica,
 * compartido por todas las réplicas del motor de envío. Es el limitador del diseño.
 */
const LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local rate = tonumber(ARGV[1]); local cap = tonumber(ARGV[2])
local v = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(v[1]) or cap
local ts = tonumber(v[2]) or now
tokens = math.min(cap, tokens + math.max(0, now - ts) * rate / 1000)
local wait = 0
if tokens >= 1 then tokens = tokens - 1 else wait = math.max(1, math.ceil((1 - tokens) * 1000 / rate)) end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], 60000)
return wait
`;

export class RedisLimiter implements Limiter {
  private readonly redis: Redis;
  private runKey = 'run';

  constructor(url: string) {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2, enableAutoPipelining: true });
    this.redis.defineCommand('takeToken', { numberOfKeys: 1, lua: LUA });
  }

  async reset(runKey: string): Promise<void> {
    this.runKey = runKey;
  }

  async acquire(provider: ProviderId): Promise<void> {
    const { ratePerSec, capacity } = LIMITER[provider];
    for (;;) {
      const wait = Number(await (this.redis as unknown as { takeToken: (...a: unknown[]) => Promise<number> }).takeToken(`tb:${this.runKey}:${provider}`, ratePerSec, capacity));
      if (wait === 0) return;
      await sleep(wait);
    }
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}

/** Mismo algoritmo en memoria, para correr la PoC sin Docker (un solo proceso). */
export class MemoryLimiter implements Limiter {
  private buckets = new Map<ProviderId, BucketState>();

  async reset(): Promise<void> {
    this.buckets.clear();
  }

  async acquire(provider: ProviderId): Promise<void> {
    const { ratePerSec, capacity } = LIMITER[provider];
    for (;;) {
      const r = takeToken(this.buckets.get(provider), Date.now(), ratePerSec, capacity);
      this.buckets.set(provider, r.state);
      if (r.waitMs === 0) return;
      await sleep(r.waitMs);
    }
  }

  async close(): Promise<void> {}
}
