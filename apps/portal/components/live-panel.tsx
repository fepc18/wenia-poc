'use client';

import { INSTRUCTION_STATES, type RunMetrics } from '@poc/shared/domain';
import { RpsChart } from './rps-chart';
import { Stat } from './ui/stat';
import { fmtMoney, fmtNum } from '@/lib/format';

const STATE_LABEL: Record<string, string> = {
  PENDING_APPROVAL: 'Por aprobar',
  READY: 'Listas',
  QUEUED: 'Tomadas',
  SENDING: 'Enviando',
  SUBMITTED: 'Enviadas',
  UNCERTAIN: 'Inciertas',
  MANUAL_REVIEW: 'Revisión manual',
  REJECTED_NO_FUNDS: 'Sin fondos',
  CANCELLED: 'Canceladas',
};

export function LivePanel({ m }: { m: RunMetrics }) {
  const a = m.providers.A;
  const b = m.providers.B;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <RpsChart label="Proveedor A" series={a?.series ?? []} limit={a?.limit ?? 100} maxRps={a?.maxRps ?? 0} color="var(--provider-a)" />
        <RpsChart label="Proveedor B" series={b?.series ?? []} limit={b?.limit ?? 25} maxRps={b?.maxRps ?? 0} color="var(--provider-b)" />
      </div>

      <div>
        <h3 className="mb-2 text-sm font-medium">Órdenes de pago por estado</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-sm tabular-nums">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th className="py-1 pr-4 text-left">Proveedor</th>
                {INSTRUCTION_STATES.map((s) => (
                  <th key={s} className="py-1 pr-4" title={s}>
                    {STATE_LABEL[s]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(['A', 'B'] as const).map((p) => (
                <tr key={p} className="border-b border-border/60">
                  <td className="py-1 pr-4 text-left font-medium">{p}</td>
                  {INSTRUCTION_STATES.map((s) => (
                    <td key={s} className="py-1 pr-4">
                      {fmtNum(m.counts[p][s] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
        <Stat label="Saldo inicial" value={fmtMoney(m.initialBalance)} />
        <Stat label="Disponible" value={fmtMoney(m.accounts?.available)} hint={`mínimo ${fmtMoney(m.accounts?.minAvailable)}`} />
        <Stat label="Reservado ahora" value={fmtMoney(m.accounts?.held)} hint={`máximo ${fmtMoney(m.accounts?.maxHeld)}`} />
        <Stat label="Debitado" value={fmtMoney(m.accounts?.debitedTotal)} hint={`${fmtNum(m.accounts?.debits)} débitos`} />
        <Stat label="Reservas vencidas" value={fmtNum(m.accounts?.expired)} hint={`TTL ${Math.round((m.accounts?.ttlMs ?? 0) / 1000)} s`} />
        <Stat label="Pagos sin débito" value={fmtNum(m.accounts?.confirmExpired)} />
        <Stat label="Duplicados A / B" value={`${fmtNum(a?.duplicates)} / ${fmtNum(b?.duplicates)}`} />
        <Stat label="Respuestas perdidas A / B" value={`${fmtNum(a?.lost)} / ${fmtNum(b?.lost)}`} />
        <Stat label="Errores 503 A / B" value={`${fmtNum(a?.transient)} / ${fmtNum(b?.transient)}`} />
        <Stat label="Respuestas 429" value={fmtNum((a?.rejected429 ?? 0) + (b?.rejected429 ?? 0))} />
        <Stat
          label="Individual p95 / máx"
          value={m.individual ? `${(m.individual.p95Ms / 1000).toFixed(2)} s` : '—'}
          hint={m.individual ? `máx ${(m.individual.maxMs / 1000).toFixed(2)} s · ${fmtNum(m.individual.count)} pagos` : 'sin tráfico'}
        />
        <Stat label="Duración envío masivo" value={m.bulkDurationS === null ? 'en curso' : `${(m.bulkDurationS / 60).toFixed(1)} min`} />
        <Stat
          label="Cupos de envío (Gateway)"
          value={fmtNum(m.gateway?.slotsGranted)}
          hint={m.gateway ? `${fmtNum(m.gateway.slotsExpired)} vencidos (SLOT_EXPIRED) · vida ${Math.round(m.gateway.slotTtlMs / 1000)} s` : 'sin datos'}
        />
        <Stat
          label="Limitador"
          value={m.gateway ? (m.gateway.redisAvailable ? 'Redis' : 'Cuota local') : '—'}
          hint={m.gateway ? `${fmtNum(m.gateway.fallbackGrants)} cupos con cuota local · cobertura ${m.gateway.coverageVersion}` : undefined}
        />
        <Stat label="Revisión manual" value={fmtNum(m.totals.MANUAL_REVIEW ?? 0)} hint="inciertos sin evidencia en el plazo" />
        <Stat
          label="Eventos en outbox"
          value={fmtNum(Object.values(m.outbox ?? {}).reduce((a, b) => a + b, 0))}
          hint={Object.entries(m.outbox ?? {})
            .map(([k, v]) => `${k.replace('payment.', '').replace('batch.', 'lote ')} ${fmtNum(v)}`)
            .join(' · ')}
        />
      </div>

      {m.companies && m.companies.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-medium">Avance por empresa (reparto del carril masivo, S11)</h3>
          <table className="w-full text-right text-sm tabular-nums">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th className="py-1 pr-4 text-left">Empresa</th>
                <th className="py-1 pr-4">Órdenes</th>
                <th className="py-1 pr-4">Resueltas</th>
                <th className="py-1 pr-4">Avance</th>
                <th className="py-1 pr-4">Terminó a los</th>
              </tr>
            </thead>
            <tbody>
              {m.companies.map((c) => {
                const done = c.resolved === c.total && c.lastResolvedAt && m.startedAt;
                return (
                  <tr key={c.company} className="border-b border-border/60">
                    <td className="py-1 pr-4 text-left font-medium">{c.company}</td>
                    <td className="py-1 pr-4">{fmtNum(c.total)}</td>
                    <td className="py-1 pr-4">{fmtNum(c.resolved)}</td>
                    <td className="py-1 pr-4">{c.total ? `${Math.round((c.resolved / c.total) * 100)} %` : '—'}</td>
                    <td className="py-1 pr-4">
                      {done ? `${((Date.parse(c.lastResolvedAt!) - Date.parse(m.startedAt!)) / 60000).toFixed(1)} min` : 'en curso'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {!m.accounts || !a || !b || !m.gateway ? (
        <p role="alert" className="text-sm text-destructive">
          Algún servicio no responde (
          {[!m.accounts && 'accounts', !a && 'provider-a', !b && 'provider-b', !m.gateway && 'provider-gateway'].filter(Boolean).join(', ')}). Revisa `docker compose ps`.
        </p>
      ) : null}
    </div>
  );
}
