'use client';

import Link from 'next/link';
import { BatchesPanel } from './batches-panel';
import { CriteriaTable } from './criteria-table';
import { LivePanel } from './live-panel';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { useFinishRun, useMetrics, useRun } from '@/lib/client';
import { fmtMoney, fmtTime } from '@/lib/format';

const FUNDS: Record<string, string> = { JIT: 'JIT', APPROVAL: 'reserva al aprobar' };
const LANES: Record<string, string> = { PRIORITY: 'carriles con prioridad', FIFO: 'FIFO compartida' };
const UNCERTAIN: Record<string, string> = {
  NAIVE_RETRY: 'reintento a ciegas',
  QUERY_NO_HOLD: 'consulta sin retener débito',
  QUERY_HOLD_DEBIT: 'consulta con débito retenido',
};

export function RunDetail({ runId }: { runId: number }) {
  const run = useRun(runId);
  const active = run.data?.run.status === 'ACTIVE';
  const metrics = useMetrics(runId, active);
  const finish = useFinishRun(runId);

  if (run.isLoading) return <p className="text-sm text-muted">Cargando corrida…</p>;
  if (run.error || !run.data) {
    return (
      <p role="alert" className="text-sm text-destructive">
        No se pudo cargar la corrida: {run.error?.message ?? 'sin datos'}
      </p>
    );
  }
  const r = run.data.run;

  return (
    <div className="space-y-6">
      <nav aria-label="Migas" className="text-sm text-muted">
        <Link href="/" className="underline-offset-2 hover:underline">
          Corridas
        </Link>{' '}
        / Corrida {r.id}
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold">
            Corrida {r.id} · {r.preset} <Badge value={r.status} />
          </h1>
          <p className="mt-1 text-sm text-muted">
            {FUNDS[r.fundsMode]} · {LANES[r.lanesMode]} · {UNCERTAIN[r.uncertainPolicy]} · perfil {r.timeProfile.id} · saldo {Math.round(r.balanceRatio * 100)} % (
            {fmtMoney(r.initialBalance)}) · semilla {r.seed} · inicio {fmtTime(r.startedAt)}
          </p>
        </div>
        <div className="flex gap-2">
          <a href={`/api/runs/${r.id}/export`} className="inline-flex min-h-9 items-center rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-slate-100">
            Exportar JSON
          </a>
          {active ? (
            <Button
              variant="secondary"
              loading={finish.isPending}
              onClick={() => {
                if (window.confirm('¿Finalizar la corrida? Se guardan las métricas actuales y se detiene el envío.')) finish.mutate();
              }}
            >
              Finalizar corrida
            </Button>
          ) : null}
        </div>
      </div>

      <BatchesPanel runId={r.id} batches={run.data.batches} active={active} />

      <Card title={metrics.data?.snapshot ? 'Resultado guardado' : 'Ejecución en vivo'}>
        {metrics.data ? <LivePanel m={metrics.data.metrics} /> : <p className="text-sm text-muted">{metrics.error ? metrics.error.message : 'Cargando métricas…'}</p>}
      </Card>

      <Card title="Criterios de éxito (sección 10.3)">
        {metrics.data ? <CriteriaTable criteria={metrics.data.criteria} /> : null}
        <p className="mt-3 text-xs text-muted">
          Los criterios se marcan como cumplidos al terminar la corrida. Uno que ya se incumplió (por ejemplo, un duplicado) se marca de inmediato.
        </p>
      </Card>
    </div>
  );
}
