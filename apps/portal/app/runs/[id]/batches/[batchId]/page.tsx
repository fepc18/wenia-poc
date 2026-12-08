import { notFound } from 'next/navigation';
import { BatchDetail } from '@/components/batch-detail';

export default async function BatchPage({ params }: { params: Promise<{ id: string; batchId: string }> }) {
  const { id, batchId } = await params;
  const runId = Number.parseInt(id, 10);
  if (!Number.isInteger(runId) || runId <= 0 || !/^[0-9a-f-]{36}$/i.test(batchId)) notFound();
  return <BatchDetail runId={runId} batchId={batchId} />;
}
