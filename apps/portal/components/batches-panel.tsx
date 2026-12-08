'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { DEMO_COMPANIES, type Batch } from '@poc/shared/domain';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { useBatchAction, useDemoUser, useGenerateBatches, useUploadBatch } from '@/lib/client';
import { fmtMoney, fmtNum } from '@/lib/format';

export function BatchesPanel({ runId, batches, active }: { runId: number; batches: Batch[]; active: boolean }) {
  const [user] = useDemoUser();
  const generate = useGenerateBatches(runId, user);
  const upload = useUploadBatch(runId, user);
  const action = useBatchAction(user);
  const [invalidRows, setInvalidRows] = useState(0);
  const [company, setCompany] = useState<string>(DEMO_COMPANIES[0]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const onFile = (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (!f.name.toLowerCase().endsWith('.csv')) return setFileError('El archivo debe ser .csv');
    if (f.size > 10 * 1024 * 1024) return setFileError('El archivo supera 10 MB');
    upload.mutate({ file: f, company }, { onSettled: () => fileRef.current && (fileRef.current.value = '') });
  };

  const err = generate.error ?? upload.error ?? action.error;

  return (
    <Card
      title="Lotes"
      actions={
        active ? (
          <>
            <label className="flex items-center gap-2 text-sm">
              Filas inválidas por lote
              <input
                type="number"
                min={0}
                max={1000}
                value={invalidRows}
                onChange={(e) => setInvalidRows(Number(e.target.value))}
                className="w-20 rounded-md border border-border px-2 py-1"
              />
            </label>
            <Button variant="secondary" loading={generate.isPending && !generate.variables?.eicar} onClick={() => generate.mutate({ count: 2, invalidRows })}>
              Generar 2 lotes de ejemplo
            </Button>
            <Button
              variant="secondary"
              loading={generate.isPending && generate.variables?.eicar === true}
              title="Lote con la firma de prueba EICAR: el escaneo antimalware lo rechaza completo (S10)"
              onClick={() => generate.mutate({ count: 1, invalidRows: 0, eicar: true })}
            >
              Lote con malware de prueba
            </Button>
            <label className="flex items-center gap-2 text-sm">
              Empresa
              <select value={company} onChange={(e) => setCompany(e.target.value)} className="rounded-md border border-border px-2 py-1">
                {DEMO_COMPANIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <Button variant="secondary" loading={upload.isPending} onClick={() => fileRef.current?.click()}>
              Subir CSV
            </Button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Archivo CSV" onChange={(e) => onFile(e.target.files?.[0])} />
          </>
        ) : null
      }
    >
      {fileError || err ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {fileError ?? err?.message}
        </p>
      ) : null}
      {batches.length === 0 ? (
        <p className="text-sm text-muted">
          Sin lotes. Como <strong>{user}</strong>, genera dos lotes de ejemplo (uno por empresa) o sube un CSV con las columnas client_ref, beneficiary_name,
          beneficiary_account, bank_code y amount.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th className="py-2 pr-4">Lote</th>
                <th className="py-2 pr-4">Empresa</th>
                <th className="py-2 pr-4">Preparó</th>
                <th className="py-2 pr-4 text-right">Filas</th>
                <th className="py-2 pr-4 text-right">Válidas</th>
                <th className="py-2 pr-4 text-right">Inválidas</th>
                <th className="py-2 pr-4 text-right">Monto</th>
                <th className="py-2 pr-4">Estado</th>
                <th className="py-2 pr-4">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => {
                const sameUser = b.createdBy === user;
                return (
                  <tr key={b.id} className="border-b border-border/60">
                    <td className="py-2 pr-4">
                      <Link href={`/runs/${runId}/batches/${b.id}`} className="font-medium text-primary underline-offset-2 hover:underline">
                        {b.label}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">{b.company}</td>
                    <td className="py-2 pr-4">{b.createdBy}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{fmtNum(b.rowsTotal)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{fmtNum(b.rowsValid)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{fmtNum(b.rowsInvalid)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{fmtMoney(b.amountTotal)}</td>
                    <td className="py-2 pr-4">
                      <Badge value={b.status} />
                    </td>
                    <td className="py-2 pr-4">
                      <div className="flex flex-wrap items-center gap-2">
                        {b.status === 'PENDING_APPROVAL' ? (
                          <Button
                            disabled={sameUser}
                            title={sameUser ? 'El aprobador debe ser distinto del preparador. Cambia de usuario arriba.' : undefined}
                            loading={action.isPending && action.variables?.id === b.id && action.variables.action === 'approve'}
                            onClick={() => action.mutate({ id: b.id, action: 'approve' })}
                          >
                            Aprobar
                          </Button>
                        ) : null}
                        {b.status === 'PENDING_APPROVAL' || b.status === 'EXECUTING' ? (
                          <Button
                            variant="destructive"
                            onClick={() => {
                              if (window.confirm(`¿Cancelar ${b.label}? Las órdenes de pago que no han salido quedarán CANCELLED.`)) {
                                action.mutate({ id: b.id, action: 'cancel' });
                              }
                            }}
                          >
                            Cancelar
                          </Button>
                        ) : null}
                        {b.status === 'PENDING_APPROVAL' && sameUser ? <span className="text-xs text-muted">Aprueba otro usuario</span> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
