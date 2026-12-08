import type { InstructionState, ProviderId, RunStrategy } from './types';

export interface AccountsMetrics {
  balance: number;
  held: number;
  available: number;
  debitedTotal: number;
  activeReservations: number;
  expired: number;
  debits: number;
  confirmExpired: number;
  rejectedNoFunds: number;
  minAvailable: number;
  maxHeld: number;
  ttlMs: number;
}

export interface ProviderMetrics {
  name: ProviderId;
  limit: number;
  calls: number;
  creates: number;
  queries: number;
  rejected429: number;
  transient: number;
  lost: number;
  payments: number;
  duplicates: number;
  maxRps: number;
  individualCalls: number;
  series: { t: number; calls: number }[];
}

export interface IndividualSummary {
  count: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  pending: number;
}

export type StateCounts = Record<ProviderId, Partial<Record<InstructionState, number>>>;

/** Métricas del Provider Gateway: cupos de envío concedidos, vencidos y uso de la cuota local. */
export interface GatewayMetrics {
  slotsGranted: number;
  slotsExpired: number;
  submits: number;
  statusQueries: number;
  fallbackGrants: number;
  redisAvailable: boolean;
  slotTtlMs: number;
  coverageVersion: string;
}

/** Avance por empresa dentro del carril masivo (S11). */
export interface CompanyProgress {
  company: string;
  total: number;
  resolved: number;
  firstResolvedAt: string | null;
  lastResolvedAt: string | null;
}

export interface RunMetrics {
  runId: number;
  strategy: RunStrategy & { preset: string };
  initialBalance: number;
  counts: StateCounts;
  totals: Partial<Record<InstructionState, number>>;
  instructionsTotal: number;
  pending: number;
  accounts: AccountsMetrics | null;
  providers: Partial<Record<ProviderId, ProviderMetrics>>;
  individual: IndividualSummary | null;
  gateway: GatewayMetrics | null;
  /** Eventos de dominio escritos en el outbox, por tipo. */
  outbox: Record<string, number>;
  companies: CompanyProgress[];
  startedAt: string | null;
  bulkFinishedAt: string | null;
  bulkDurationS: number | null;
  finished: boolean;
}

export type CriterionStatus = 'PASS' | 'FAIL' | 'PENDING';

export interface Criterion {
  id: string;
  label: string;
  value: string;
  threshold: string;
  status: CriterionStatus;
}

/** Criterios de éxito de la sección 10.3, evaluados sobre las métricas de una corrida. */
export function evaluateCriteria(m: RunMetrics): Criterion[] {
  const done = m.finished;
  const judge = (ok: boolean, canFailEarly: boolean): CriterionStatus =>
    !ok && canFailEarly ? 'FAIL' : done ? (ok ? 'PASS' : 'FAIL') : 'PENDING';

  const expired = m.accounts?.expired ?? 0;
  const duplicates = (m.providers.A?.duplicates ?? 0) + (m.providers.B?.duplicates ?? 0);
  const unfunded = m.accounts?.confirmExpired ?? 0;
  const maxA = m.providers.A?.maxRps ?? 0;
  const maxB = m.providers.B?.maxRps ?? 0;
  const r429 = (m.providers.A?.rejected429 ?? 0) + (m.providers.B?.rejected429 ?? 0);
  const p95 = m.individual?.p95Ms ?? 0;
  const debited = m.accounts?.debitedTotal ?? 0;
  const minAvail = m.accounts?.minAvailable ?? 0;
  const manual = m.totals.MANUAL_REVIEW ?? 0;
  const resolved =
    (m.totals.SUBMITTED ?? 0) + (m.totals.REJECTED_NO_FUNDS ?? 0) + (m.totals.CANCELLED ?? 0) + manual;

  return [
    { id: 'expired', label: 'Reservas vencidas', value: String(expired), threshold: '0', status: judge(expired === 0, true) },
    { id: 'duplicates', label: 'Pagos duplicados en el proveedor', value: String(duplicates), threshold: '0', status: judge(duplicates === 0, true) },
    { id: 'unfunded', label: 'Pagos ejecutados sin débito', value: String(unfunded), threshold: '0', status: judge(unfunded === 0, true) },
    {
      id: 'rps',
      label: 'rps máximo hacia A / B (incluye consultas)',
      value: `${maxA} / ${maxB}${r429 > 0 ? ` · ${r429} respuestas 429` : ''}`,
      threshold: '≤ 100 / ≤ 25',
      status: judge(maxA <= 100 && maxB <= 25 && r429 === 0, true),
    },
    {
      id: 'individual',
      label: 'Espera del tráfico individual por cupo, p95',
      value: m.individual ? `${(p95 / 1000).toFixed(2)} s` : 'sin tráfico individual',
      threshold: '≤ 1 s',
      status: m.individual ? judge(p95 <= 1000, false) : 'PENDING',
    },
    {
      id: 'funds',
      label: 'Fondos: debitado ≤ saldo inicial, saldo nunca negativo, todo resuelto',
      value: `debitado ${debited} de ${m.initialBalance} · mínimo disponible ${minAvail} · resueltas ${resolved}/${m.instructionsTotal}${manual > 0 ? ` (${manual} en MANUAL_REVIEW)` : ''}`,
      threshold: 'sí',
      status: judge(debited <= m.initialBalance && minAvail >= 0 && resolved === m.instructionsTotal, debited > m.initialBalance || minAvail < 0),
    },
  ];
}
