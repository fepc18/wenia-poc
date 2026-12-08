import { CONTRACT_RPS } from './profiles';
import type { RunResult } from './result';

export interface Criterion {
  id: 'expired' | 'unfunded' | 'funds' | 'rps' | 'resolved' | 'noFunds';
  label: string;
  value: string;
  threshold: string;
  pass: boolean;
}

const fmt = (n: number) => n.toLocaleString('es-CO');

/** Criterios de éxito de la hipótesis, evaluados sobre una corrida terminada. */
export function evaluate(r: RunResult): Criterion[] {
  const a = r.accounts;
  const pA = r.providers.A;
  const pB = r.providers.B;
  const rejected = r.rejectedAtApproval + r.rejectedAtSend;
  return [
    {
      id: 'expired',
      label: 'Reservas vencidas antes de debitar',
      value: `${fmt(a.expired)} (${fmt(a.expiredAmount)} COP)`,
      threshold: '0',
      pass: a.expired === 0,
    },
    {
      id: 'unfunded',
      label: 'Pagos ejecutados sin débito',
      value: fmt(a.confirmExpired),
      threshold: '0',
      pass: a.confirmExpired === 0,
    },
    {
      id: 'funds',
      label: 'Debitado ≤ saldo inicial y saldo disponible nunca negativo',
      value: `${fmt(a.debitedTotal)} de ${fmt(r.initialBalance)} · mínimo disponible ${fmt(a.minAvailable)}`,
      threshold: 'sí',
      pass: a.debitedTotal <= r.initialBalance && a.minAvailable >= 0,
    },
    {
      id: 'rps',
      label: 'rps máximo hacia A / B y respuestas 429',
      value: `${pA.maxRps} / ${pB.maxRps} · 429: ${pA.rejected429 + pB.rejected429}`,
      threshold: `≤ ${CONTRACT_RPS.A} / ≤ ${CONTRACT_RPS.B} · 0`,
      pass: pA.maxRps <= CONTRACT_RPS.A && pB.maxRps <= CONTRACT_RPS.B && pA.rejected429 + pB.rejected429 === 0,
    },
    {
      id: 'resolved',
      label: 'Todas las órdenes resueltas, sin pagos duplicados',
      value: `${fmt(r.submitted + rejected)} de ${fmt(r.orders)} · duplicados ${pA.duplicates + pB.duplicates}`,
      threshold: 'todas · 0',
      pass: r.submitted + rejected === r.orders && pA.duplicates + pB.duplicates === 0,
    },
    {
      id: 'noFunds',
      label: 'Sin fondos: REJECTED_NO_FUNDS inmediato, sin reintento',
      value: `${fmt(rejected)} rechazadas · ${r.rejectedRetries} reintentos`,
      threshold: r.fundsRatio < 1 ? '> 0 rechazadas · 0 reintentos' : '0 reintentos',
      pass: r.rejectedRetries === 0 && (r.fundsRatio >= 1 || rejected > 0),
    },
  ];
}

export function allPass(criteria: readonly Criterion[]): boolean {
  return criteria.every((c) => c.pass);
}

/**
 * Veredicto de la hipótesis: JIT cumple todos los criterios en cada corrida y reservar al
 * aprobar deja vencer reservas en el mismo escenario (si no vencieran, el escenario no
 * estaría probando nada).
 */
export function verdict(results: readonly RunResult[]): { confirmed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const jit = results.filter((r) => r.mode === 'JIT');
  const approval = results.filter((r) => r.mode === 'APPROVAL');
  const jitFails = jit.filter((r) => !allPass(evaluate(r)));
  if (jit.length === 0) reasons.push('No hubo corridas JIT.');
  for (const r of jitFails) {
    const failed = evaluate(r).filter((c) => !c.pass).map((c) => c.label);
    reasons.push(`JIT con fondos ${Math.round(r.fundsRatio * 100)} % y semilla ${r.seed} incumple: ${failed.join('; ')}.`);
  }
  const approvalNoExpiry = approval.filter((r) => r.accounts.expired === 0);
  if (approval.length > 0 && approvalNoExpiry.length === approval.length) {
    reasons.push('Reservar al aprobar no dejó vencer reservas: el escenario no reproduce el problema (revisa el perfil).');
  }
  return { confirmed: jit.length > 0 && reasons.length === 0, reasons };
}
