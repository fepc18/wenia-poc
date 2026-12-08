import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Endpoints } from '../src/clients';
import { CONTRACT_RPS, PROFILES, allPass, evaluate } from '../src/domain';
import { runScenario } from '../src/engine';
import { MemoryLimiter } from '../src/limiter';
import { startAccounts, startProvider } from '../src/sims/services';

// Integración en un solo proceso: dobles por HTTP + motor real + limitador en memoria.
// Perfil "prueba": 2 × 100 filas y TTL de 1,5 s; B tarda ~3,5 s en enviar su parte.
let servers: Server[] = [];
let endpoints: Endpoints;
const limiter = new MemoryLimiter();
const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

beforeAll(async () => {
  servers = await Promise.all([startAccounts(0), startProvider('A', CONTRACT_RPS.A, 0), startProvider('B', CONTRACT_RPS.B, 0)]);
  endpoints = { accounts: url(servers[0]!), providers: { A: url(servers[1]!), B: url(servers[2]!) } };
});
afterAll(async () => {
  for (const s of servers) s.closeAllConnections();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

describe('motor de envío', () => {
  it('JIT con fondos al 100 %: cumple todos los criterios', async () => {
    const r = await runScenario({ mode: 'JIT', profile: PROFILES.prueba!, seed: 3, fundsRatio: 1, endpoints, limiter });
    expect(evaluate(r).filter((c) => !c.pass)).toEqual([]);
    expect(r.submitted).toBe(200);
    expect(r.accounts.maxHeld).toBeLessThan(r.totalAmount * 0.2);
  });

  it('JIT con fondos al 70 %: rechaza en el envío, sin saldo negativo', async () => {
    const r = await runScenario({ mode: 'JIT', profile: PROFILES.prueba!, seed: 3, fundsRatio: 0.7, endpoints, limiter });
    expect(allPass(evaluate(r))).toBe(true);
    expect(r.rejectedAtSend).toBeGreaterThan(0);
    expect(r.rejectedAtApproval).toBe(0);
  });

  it('reservar al aprobar: las reservas vencen antes de enviar', async () => {
    const r = await runScenario({ mode: 'APPROVAL', profile: PROFILES.prueba!, seed: 3, fundsRatio: 1, endpoints, limiter });
    expect(r.accounts.expired).toBeGreaterThan(0);
    expect(r.accounts.maxHeld).toBe(r.totalAmount);
    expect(evaluate(r).find((c) => c.id === 'expired')!.pass).toBe(false);
  });
});
