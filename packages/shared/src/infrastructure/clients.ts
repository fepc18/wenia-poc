import mysql from 'mysql2/promise';
import { Redis } from 'ioredis';
import { S3Client, CreateBucketCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { SQSClient, CreateQueueCommand, GetQueueUrlCommand, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { config } from './config';

// Singletons por proceso. En Next.js se guardan en globalThis para sobrevivir a la recarga en desarrollo.
const g = globalThis as unknown as {
  __pocPool?: mysql.Pool;
  __pocRedis?: Redis;
  __pocS3?: S3Client;
  __pocSqs?: SQSClient;
  __pocQueueUrls?: Map<string, Promise<string>>;
  __pocBuckets?: Set<string>;
};

export type Conn = mysql.PoolConnection;
/** Pool o conexión dentro de una transacción: el repositorio acepta ambos. */
export type Q = mysql.Pool | mysql.PoolConnection;

/** Pool de MySQL 8.0 (Aurora MySQL 3 en el diseño). Fechas en UTC y BIGINT como number. */
export function db(): mysql.Pool {
  if (!g.__pocPool) {
    g.__pocPool = mysql.createPool({
      uri: config.databaseUrl,
      connectionLimit: config.dbPoolSize,
      timezone: 'Z',
      supportBigNumbers: true,
      bigNumberStrings: false,
      decimalNumbers: true,
      waitForConnections: true,
      enableKeepAlive: true,
    });
  }
  return g.__pocPool;
}

/** Ejecuta `fn` en una transacción: COMMIT si termina bien, ROLLBACK si lanza. */
const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/**
 * Transacción con reintento: InnoDB puede abortar una transacción por deadlock
 * (p. ej. reclamo con SKIP LOCKED concurrente con actualizaciones masivas). La guía de
 * MySQL es reintentarla completa; el cuerpo debe ser idempotente respecto a la base.
 */
export async function tx<T>(fn: (c: Conn) => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    const c = await db().getConnection();
    try {
      await c.beginTransaction();
      const out = await fn(c);
      await c.commit();
      return out;
    } catch (e) {
      await c.rollback().catch(() => undefined);
      const code = (e as { code?: string }).code;
      if (i < attempts && code && RETRYABLE.has(code)) {
        await new Promise((r) => setTimeout(r, 20 * i + Math.random() * 30));
        continue;
      }
      throw e;
    } finally {
      c.release();
    }
  }
}

export function redis(): Redis {
  if (!g.__pocRedis) {
    g.__pocRedis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableAutoPipelining: true, connectTimeout: 2000 });
    // Sin este manejador, un Redis caído tumba el proceso; el Gateway lo trata como "usar cuota local".
    g.__pocRedis.on('error', () => undefined);
  }
  return g.__pocRedis;
}

export function s3(): S3Client {
  if (!g.__pocS3) {
    g.__pocS3 = new S3Client({
      endpoint: config.s3Endpoint,
      region: config.s3Region,
      forcePathStyle: true,
      credentials: { accessKeyId: config.s3AccessKey, secretAccessKey: config.s3SecretKey },
    });
  }
  return g.__pocS3;
}

export function sqs(): SQSClient {
  if (!g.__pocSqs) {
    g.__pocSqs = new SQSClient({
      endpoint: config.sqsEndpoint,
      region: config.awsRegion,
      credentials: { accessKeyId: 'x', secretAccessKey: 'x' },
    });
  }
  return g.__pocSqs;
}

/** Crea un bucket si no existe (en AWS lo crea Terraform, con SSE-KMS y bloqueo de acceso público). */
export async function ensureBucket(bucket: string): Promise<void> {
  g.__pocBuckets ??= new Set();
  if (g.__pocBuckets.has(bucket)) return;
  try {
    await s3().send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3().send(new CreateBucketCommand({ Bucket: bucket })).catch((e: unknown) => {
      const name = (e as { name?: string }).name ?? '';
      if (!name.includes('BucketAlready')) throw e;
    });
  }
  g.__pocBuckets.add(bucket);
}

/** Buckets de la PoC: cuarentena (entrada) y resultados. */
export async function ensureBuckets(): Promise<void> {
  await ensureBucket(config.s3QuarantineBucket);
  await ensureBucket(config.s3ResultsBucket);
}

/** URL de una cola. Si no existe (p. ej. fuera de compose), la crea con su DLQ (3 recepciones). */
export function queueUrl(name: string = config.sqsQueue): Promise<string> {
  g.__pocQueueUrls ??= new Map();
  const cached = g.__pocQueueUrls.get(name);
  if (cached) return cached;
  const p = (async () => {
    const existing = await sqs()
      .send(new GetQueueUrlCommand({ QueueName: name }))
      .catch(() => null);
    if (existing?.QueueUrl) return existing.QueueUrl;
    const dlq = await sqs().send(new CreateQueueCommand({ QueueName: `${name}-dlq` }));
    const attrs = await sqs().send(new GetQueueAttributesCommand({ QueueUrl: dlq.QueueUrl, AttributeNames: ['QueueArn'] }));
    const dlqArn = attrs.Attributes?.QueueArn;
    if (!dlqArn) throw new Error('No se obtuvo el ARN de la DLQ');
    const created = await sqs().send(
      new CreateQueueCommand({
        QueueName: name,
        Attributes: { VisibilityTimeout: '120', RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: 3 }) },
      }),
    );
    if (!created.QueueUrl) throw new Error('No se obtuvo la URL de la cola');
    return created.QueueUrl;
  })().catch((e: unknown) => {
    g.__pocQueueUrls?.delete(name);
    throw e;
  });
  g.__pocQueueUrls.set(name, p);
  return p;
}
