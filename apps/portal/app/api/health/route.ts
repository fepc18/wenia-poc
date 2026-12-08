import { NextResponse } from 'next/server';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { accounts, config, db, ensureBuckets, gateway, providers, queueUrl, redis, s3 } from '@poc/shared/infrastructure';

export const dynamic = 'force-dynamic';

async function check(fn: () => Promise<unknown>): Promise<'ok' | 'error'> {
  try {
    await fn();
    return 'ok';
  } catch {
    return 'error';
  }
}

/** Estado de cada dependencia. 503 si alguna falla. */
export async function GET(): Promise<Response> {
  const result = {
    mysql: await check(() => db().query('SELECT 1')),
    redis: await check(() => redis().ping()),
    s3: await check(async () => {
      await ensureBuckets();
      await s3().send(new HeadBucketCommand({ Bucket: config.s3QuarantineBucket }));
      await s3().send(new HeadBucketCommand({ Bucket: config.s3ResultsBucket }));
    }),
    sqs: await check(async () => {
      await queueUrl(config.sqsScanQueue);
      await queueUrl(config.sqsQueue);
    }),
    providerGateway: await check(() => gateway.capabilities()),
    accounts: await check(() => accounts.metrics()),
    providerA: await check(() => providers.metrics('A')),
    providerB: await check(() => providers.metrics('B')),
  };
  const ok = Object.values(result).every((v) => v === 'ok');
  return NextResponse.json({ ok, services: result }, { status: ok ? 200 : 503 });
}
