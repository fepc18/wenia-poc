import { accountsClient, providerClient, type Endpoints } from './clients';
import {
  CONTRACT_RPS,
  PROVIDERS,
  WORKERS,
  generateOrders,
  percentile,
  totalAmount,
  type FundsMode,
  type PaymentOrder,
  type Profile,
  type ProviderId,
  type RunResult,
  type Sample,
} from './domain';
import type { Limiter } from './limiter';

export interface RunOptions {
  mode: FundsMode;
  profile: Profile;
  seed: number;
  /** Saldo de la empresa como fracción del total de los lotes (1 = alcanza para todo). */
  fundsRatio: number;
  endpoints: Endpoints;
  limiter: Limiter;
  onProgress?: (msg: string) => void;
  /** Se llama con cada muestra (una por segundo). */
  onSample?: (s: Sample, total: number) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ejecuta una corrida: genera los lotes, los aprueba y los envía al ritmo del cupo de cada proveedor.
 *
 * APPROVAL: al aprobar se reservan todas las órdenes (lo que no alcanza queda REJECTED_NO_FUNDS).
 *           Antes de enviar se verifica la reserva; si venció, Accounts la recrea (y la cuenta).
 * JIT:      no se toca Accounts al aprobar. Cada orden: token del limitador → reserva → envío →
 *           confirmación del débito. Si la reserva falla, REJECTED_NO_FUNDS sin reintento y sin
 *           llamar al proveedor.
 */
export async function runScenario(o: RunOptions): Promise<RunResult> {
  const accounts = accountsClient(o.endpoints.accounts);
  const providers = {
    A: providerClient(o.endpoints.providers.A),
    B: providerClient(o.endpoints.providers.B),
  };
  const orders = generateOrders(o.seed, o.profile.batches, o.profile.rowsPerBatch);
  const total = totalAmount(orders);
  const initialBalance = Math.round(total * o.fundsRatio);

  await accounts.reset(initialBalance, o.profile.reservationTtlMs);
  await Promise.all(PROVIDERS.map((p) => providers[p].reset()));
  await o.limiter.reset(`${o.mode}-${o.seed}-${Date.now()}`);

  const firstReservedAt = new Map<string, number>();
  const rejected = new Set<string>();
  let rejectedAtApproval = 0;
  let rejectedAtSend = 0;
  let rejectedRetries = 0;
  let submitted = 0;
  let firstPaymentAt = 0;
  const ages: number[] = [];

  const t0 = Date.now();

  // 1. Aprobación (los dos lotes a la vez, como en la quincena).
  if (o.mode === 'APPROVAL') {
    for (let i = 0; i < orders.length; i += 1_000) {
      const chunk = orders.slice(i, i + 1_000);
      const now = Date.now();
      const r = await accounts.reserveBatch(chunk.map((x) => ({ ref: x.id, amount: x.amount })));
      for (const ref of r.reserved) firstReservedAt.set(ref, now);
      for (const ref of r.rejected) rejected.add(ref);
      rejectedAtApproval += r.rejected.length;
    }
  }
  const approvalMs = Date.now() - t0;

  // 2. Envío: una cola por proveedor, N envíos concurrentes, cada uno con su token.
  const queues: Record<ProviderId, PaymentOrder[]> = { A: [], B: [] };
  for (const ord of orders) if (!rejected.has(ord.id)) queues[ord.provider].push(ord);

  async function sendOne(ord: PaymentOrder): Promise<void> {
    // Una orden rechazada por fondos nunca se vuelve a intentar (S1, opción c).
    if (rejected.has(ord.id)) {
      rejectedRetries++;
      return;
    }
    await o.limiter.acquire(ord.provider);
    // Con JIT es la primera reserva; con APPROVAL confirma que la reserva de la aprobación sigue viva
    // (ALREADY_RESERVED) o la recrea si venció.
    const res = await accounts.reserve(ord.id, ord.amount);
    if (res === 'INSUFFICIENT_FUNDS') {
      rejected.add(ord.id);
      rejectedAtSend++;
      return;
    }
    if (!firstReservedAt.has(ord.id)) firstReservedAt.set(ord.id, Date.now());
    for (;;) {
      const sent = await providers[ord.provider].createPayment(ord.id, ord.amount);
      if (sent === 'CREATED') break;
      // No debería pasar (el limitador deja margen); si pasa, se espera y se reintenta la misma orden.
      await sleep(1_000);
      await o.limiter.acquire(ord.provider);
    }
    await accounts.confirm(ord.id);
    ages.push(Date.now() - firstReservedAt.get(ord.id)!);
    submitted++;
    if (firstPaymentAt === 0) firstPaymentAt = Date.now();
  }

  async function worker(p: ProviderId): Promise<void> {
    for (let ord = queues[p].shift(); ord; ord = queues[p].shift()) await sendOne(ord);
  }

  const timeline: Sample[] = [];
  let sampling = false;
  const takeSample = async () => {
    if (sampling) return;
    sampling = true;
    try {
      const m = await accounts.metrics();
      const s: Sample = {
        tMs: Date.now() - t0,
        resolved: submitted + rejectedAtApproval + rejectedAtSend,
        held: m.held,
        expired: m.expired,
        confirmExpired: m.confirmExpired,
      };
      timeline.push(s);
      o.onSample?.(s, orders.length);
    } catch {
      /* una muestra perdida no afecta la corrida */
    } finally {
      sampling = false;
    }
  };
  await takeSample();
  const sampler = setInterval(takeSample, 1_000);
  const progress = setInterval(() => {
    const done = submitted + rejectedAtApproval + rejectedAtSend;
    o.onProgress?.(`${o.mode} fondos ${Math.round(o.fundsRatio * 100)} %: ${done}/${orders.length} resueltas (${Math.round((Date.now() - t0) / 1000)} s)`);
  }, 5_000);
  try {
    await Promise.all(PROVIDERS.flatMap((p) => Array.from({ length: WORKERS[p] }, () => worker(p))));
  } finally {
    clearInterval(progress);
    clearInterval(sampler);
  }
  const durationMs = Date.now() - t0;
  while (sampling) await sleep(10);
  await takeSample();

  const [acc, pA, pB] = await Promise.all([accounts.metrics(), providers.A.metrics(), providers.B.metrics()]);
  return {
    mode: o.mode,
    profile: o.profile.name,
    seed: o.seed,
    fundsRatio: o.fundsRatio,
    orders: orders.length,
    totalAmount: total,
    initialBalance,
    submitted,
    rejectedAtApproval,
    rejectedAtSend,
    rejectedRetries,
    approvalMs,
    firstPaymentMs: firstPaymentAt ? firstPaymentAt - t0 : 0,
    durationMs,
    reservationAgeMs: { p50: percentile(ages, 50), p95: percentile(ages, 95), max: percentile(ages, 100) },
    accounts: acc,
    providers: { A: { ...pA, limit: CONTRACT_RPS.A }, B: { ...pB, limit: CONTRACT_RPS.B } },
    timeline,
  };
}
