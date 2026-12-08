import { ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import type { BatchUploadedMessage } from '@poc/shared/application';
import { ensureBuckets, log, queueUrl, sqs } from '@poc/shared/infrastructure';

/**
 * Consumidor genérico de SQS con espera larga. Si el procesamiento falla, el mensaje no se borra:
 * vuelve a la cola al vencer la visibilidad y tras 3 recepciones va a la DLQ.
 */
export async function consumeQueue(
  signal: AbortSignal,
  name: string,
  queue: string,
  fn: (msg: BatchUploadedMessage) => Promise<unknown>,
): Promise<void> {
  await ensureBuckets();
  const url = await queueUrl(queue);
  log('info', `${name} listo`, { queue: url });
  while (!signal.aborted) {
    try {
      const res = await sqs().send(new ReceiveMessageCommand({ QueueUrl: url, MaxNumberOfMessages: 1, WaitTimeSeconds: 10 }));
      for (const m of res.Messages ?? []) {
        try {
          const r = await fn(JSON.parse(m.Body ?? '{}') as BatchUploadedMessage);
          log('info', `${name}: mensaje procesado`, r as Record<string, unknown>);
          await sqs().send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: m.ReceiptHandle }));
        } catch (e) {
          log('error', `${name}: falló el procesamiento`, { error: (e as Error).message });
        }
      }
    } catch (e) {
      log('warn', 'cola no disponible, reintento en 2 s', { queue, error: (e as Error).message });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
