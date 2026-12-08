import type { LanesMode } from '@poc/shared/domain';

export function isValidLanes(v: unknown): v is LanesMode {
  return v === 'PRIORITY' || v === 'FIFO';
}
