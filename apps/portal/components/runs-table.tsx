'use client';

import Link from 'next/link';
import type { Criterion } from '@poc/shared/domain';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { useRuns } from '@/lib/client';
import { fmtTime } from '@/lib/format';

export function RunsTable() {
  const { data, isLoading, error, refetch } = useRuns();

  return (
    <Card title="Corridas">
      {isLoading ? <p className="text-sm text-muted">Cargando…</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          No se pudo cargar la lista: {error.message}.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Reintentar
          </button>
        </p>
      ) : null}
      {data && data.runs.length === 0 ? <p className="text-sm text-muted">Aún no hay corridas. Crea la primera con E4.</p> : null}
      {data && data.runs.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th className="py-2 pr-4">#</th>
                <th className="py-2 pr-4">Config</th>
                <th className="py-2 pr-4">Perfil</th>
                <th className="py-2 pr-4">Saldo</th>
                <th className="py-2 pr-4">Estado</th>
                <th className="py-2 pr-4">Criterios</th>
                <th className="py-2 pr-4">Creada</th>
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => {
                const criteria = (r.results as { criteria?: Criterion[] } | null)?.criteria;
                const passed = criteria?.filter((c) => c.status === 'PASS').length;
                return (
                  <tr key={r.id} className="border-b border-border/60 hover:bg-slate-50">
                    <td className="py-2 pr-4">
                      <Link href={`/runs/${r.id}`} className="font-medium text-primary underline-offset-2 hover:underline">
                        {r.id}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">{r.preset}</td>
                    <td className="py-2 pr-4">{r.timeProfile.id}</td>
                    <td className="py-2 pr-4 tabular-nums">{Math.round(r.balanceRatio * 100)} %</td>
                    <td className="py-2 pr-4">
                      <Badge value={r.status} />
                    </td>
                    <td className="py-2 pr-4 tabular-nums">{criteria ? `${passed}/${criteria.length} ${passed === criteria.length ? '✓' : '✗'}` : '—'}</td>
                    <td className="py-2 pr-4 tabular-nums">{fmtTime(r.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
