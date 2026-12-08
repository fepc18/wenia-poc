import { AccountsSim, accountsHandler } from './accounts';
import { ProviderSim, providerHandler } from './provider';
import { serve } from './http';

// Un solo binario para los tres dobles; ROLE decide cuál levantar.
const role = process.env.ROLE ?? 'accounts';
const port = Number.parseInt(process.env.PORT ?? '4001', 10);
const num = (name: string, fallback: number) => {
  const v = process.env[name];
  return v ? Number(v) : fallback;
};

if (role === 'accounts') {
  serve(port, 'accounts-sim', accountsHandler(new AccountsSim()));
} else if (role === 'provider-a' || role === 'provider-b') {
  const isA = role === 'provider-a';
  const sim = new ProviderSim({
    name: isA ? 'A' : 'B',
    limit: num('PROVIDER_LIMIT_RPS', isA ? 100 : 25),
    idempotent: isA,
    pTransient: num('P_TRANSIENT', 0.02),
    pLost: num('P_LOST', 0.03),
    lostDelayMs: num('LOST_DELAY_MS', 4000),
    minLatencyMs: num('MIN_LATENCY_MS', 20),
    maxLatencyMs: num('MAX_LATENCY_MS', 80),
  });
  serve(port, `${role}-sim`, providerHandler(sim));
} else {
  console.error(`ROLE desconocido: ${role}`);
  process.exit(1);
}
