import { CONTRACT_RPS } from '../domain';
import { startAccounts, startProvider } from './services';

/** Arranca un doble como proceso propio (docker compose). ROLE = accounts | provider-a | provider-b. */
const role = process.env.ROLE;
const port = Number.parseInt(process.env.PORT ?? '4000', 10);

if (role === 'accounts') await startAccounts(port);
else if (role === 'provider-a') await startProvider('A', CONTRACT_RPS.A, port);
else if (role === 'provider-b') await startProvider('B', CONTRACT_RPS.B, port);
else {
  console.error('ROLE debe ser accounts, provider-a o provider-b');
  process.exit(1);
}
console.log(JSON.stringify({ msg: 'doble listo', role, port }));
