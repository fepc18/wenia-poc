import { log } from '@poc/shared/infrastructure';
import { runIngestor } from './ingestor';
import { runDispatcher } from './dispatcher';
import { runTransfersTraffic } from './transfers-traffic';
import { runMalwareScanner } from './malware-scanner';

// Una imagen, cuatro procesos: ROLE decide cuál corre (como contenedores separados en el diseño).
const role = process.env.ROLE ?? 'dispatcher';
const ctrl = new AbortController();
process.on('SIGTERM', () => ctrl.abort());
process.on('SIGINT', () => ctrl.abort());

const roles: Record<string, (s: AbortSignal) => Promise<void>> = {
  'malware-scanner': runMalwareScanner,
  ingestor: runIngestor,
  dispatcher: runDispatcher,
  'transfers-traffic': runTransfersTraffic,
};

const fn = roles[role];
if (!fn) {
  log('error', `ROLE desconocido: ${role}`);
  process.exit(1);
}

fn(ctrl.signal)
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    log('error', 'el proceso terminó con error', { role, error: (e as Error).message });
    process.exit(1);
  });
