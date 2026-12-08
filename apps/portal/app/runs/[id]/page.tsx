import { notFound } from 'next/navigation';
import { RunDetail } from '@/components/run-detail';

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const runId = Number.parseInt(id, 10);
  if (!Number.isInteger(runId) || runId <= 0) notFound();
  return <RunDetail runId={runId} />;
}
