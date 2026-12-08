import { ingestBatch } from '@poc/shared/application';
import { config } from '@poc/shared/infrastructure';
import { consumeQueue } from './queue-worker';

/** Batch Ingestor: consume la cola de archivos limpios y valida el CSV. */
export function runIngestor(signal: AbortSignal): Promise<void> {
  return consumeQueue(signal, 'ingestor', config.sqsQueue, ingestBatch);
}
