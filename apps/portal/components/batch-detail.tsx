'use client';

import Link from 'next/link';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { Stat } from './ui/stat';
import { useBatch } from '@/lib/client';
import { fmtMoney, fmtNum } from '@/lib/format';

export function BatchDetail({ runId, batchId }: { runId: number; batchId: string }) {
  const { data, error, isLoading } = useBatch(batchId);
  if (isLoading) return <p className="text-sm text-muted">Cargando lote…</p>;
  if (error || !data) {
    return (
      <p role="alert" className="text-sm text-destructive">
        No se pudo cargar el lote: {error?.message}
      </p>
    );
  }
  const { batch: b, errors, counts } = data;
  return (
    <div className="space-y-6">
      <nav aria-label="Migas" className="text-sm text-muted">
        <Link href="/" className="hover:underline">
          Corridas
        </Link>{' '}
        /{' '}
        <Link href={`/runs/${runId}`} className="hover:underline">
          Corrida {runId}
        </Link>{' '}
        / {b.label}
      </nav>
      <h1 className="flex items-center gap-3 text-2xl font-semibold">
        Lote {b.label} <Badge value={b.status} />
      </h1>
      {b.status === 'UPLOADED' ? (
        <p className="text-sm text-muted" aria-live="polite">
          Archivo en cuarentena: esperando el escaneo antimalware…
        </p>
      ) : null}
      {b.status === 'VALIDATING' ? (
        <p className="text-sm text-muted" aria-live="polite">
          Archivo limpio. Validando filas…
        </p>
      ) : null}
      {b.status === 'REJECTED' ? (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          El escaneo antimalware encontró una amenaza. El lote se rechazó completo, no se procesó ninguna fila y se alertó a seguridad.
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Filas" value={fmtNum(b.rowsTotal)} />
        <Stat label="Válidas" value={fmtNum(b.rowsValid)} />
        <Stat label="Inválidas" value={fmtNum(b.rowsInvalid)} />
        <Stat label="Monto válido" value={fmtMoney(b.amountTotal)} />
        <Stat label="Empresa · preparó / aprobó" value={`${b.company} · ${b.createdBy} / ${b.approvedBy ?? '—'}`} />
      </div>
      {data.exceedsBalance ? (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          ⚠ El monto supera el saldo disponible ({fmtMoney(data.availableBalance)}). Se ejecutará lo que alcance; el resto quedará como REJECTED_NO_FUNDS.
        </p>
      ) : null}
      <Card title="Órdenes de pago por estado y proveedor">
        <ul className="space-y-1 text-sm tabular-nums">
          {(['A', 'B'] as const).map((p) => (
            <li key={p}>
              <strong>{p}:</strong>{' '}
              {Object.entries(counts[p])
                .map(([s, n]) => `${s} ${fmtNum(n)}`)
                .join(' · ') || 'sin órdenes de pago'}
            </li>
          ))}
        </ul>
      </Card>
      <Card
        title={`Filas inválidas${errors.length === 200 ? ' (primeras 200)' : ''}`}
        actions={
          data.errorsFileAvailable ? (
            <a href={`/api/batches/${b.id}/errors-file`} className="text-sm text-primary underline-offset-2 hover:underline">
              Descargar reporte de errores (CSV)
            </a>
          ) : null
        }
      >
        {errors.length === 0 ? (
          <p className="text-sm text-muted">Sin errores de validación.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th className="py-1 pr-4">Fila</th>
                <th className="py-1 pr-4">Motivo</th>
              </tr>
            </thead>
            <tbody>
              {errors.map((e, i) => (
                <tr key={`${e.row}-${i}`} className="border-b border-border/60">
                  <td className="py-1 pr-4 tabular-nums">{e.row}</td>
                  <td className="py-1 pr-4">{e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
