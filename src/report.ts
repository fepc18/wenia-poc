import { allPass, evaluate, verdict, type RunResult } from './domain';

const fmt = (n: number) => n.toLocaleString('es-CO');
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const pct = (n: number, d: number) => (d === 0 ? '0 %' : `${((n / d) * 100).toFixed(1)} %`);
const label = (r: RunResult) => `${r.mode === 'APPROVAL' ? 'Reservar al aprobar' : 'JIT'} · fondos ${Math.round(r.fundsRatio * 100)} % · semilla ${r.seed}`;

/** Resumen en Markdown de un conjunto de corridas (se guarda junto a los JSON). */
export function markdownSummary(results: readonly RunResult[], meta: { profile: string; limiter: string; startedAt: string }): string {
  const v = verdict(results);
  const lines: string[] = [];
  lines.push(`# Resultados · perfil ${meta.profile}`, '');
  lines.push(`Fecha: ${meta.startedAt} · Limitador: ${meta.limiter}`, '');
  lines.push(`**Hipótesis ${v.confirmed ? 'CONFIRMADA' : 'NO CONFIRMADA'}.**`);
  for (const r of v.reasons) lines.push(`- ${r}`);
  lines.push('');
  lines.push('## Criterios por corrida', '');
  lines.push('| Corrida | ' + evaluate(results[0]!).map((c) => c.label).join(' | ') + ' | Cumple |');
  lines.push('|---|' + evaluate(results[0]!).map(() => '---').join('|') + '|---|');
  for (const r of results) {
    const cs = evaluate(r);
    lines.push(`| ${label(r)} | ${cs.map((c) => `${c.pass ? '✓' : '✗'} ${c.value}`).join(' | ')} | ${allPass(cs) ? 'sí' : 'no'} |`);
  }
  lines.push('');
  lines.push('## Indicadores complementarios', '');
  lines.push('| Corrida | Enviadas | Rechazadas al aprobar / al enviar | Reservas recreadas | Dinero retenido máximo | Primera reserva → débito (p95 / máx.) | Primer pago | Duración |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of results) {
    lines.push(
      `| ${label(r)} | ${fmt(r.submitted)} | ${fmt(r.rejectedAtApproval)} / ${fmt(r.rejectedAtSend)} | ${fmt(r.accounts.recreated)} | ${fmt(r.accounts.maxHeld)} (${pct(r.accounts.maxHeld, r.totalAmount)} del total) | ${sec(r.reservationAgeMs.p95)} / ${sec(r.reservationAgeMs.max)} | ${sec(r.firstPaymentMs)} | ${sec(r.durationMs)} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

/** Tabla corta para la consola. */
export function consoleSummary(results: readonly RunResult[]): string {
  const v = verdict(results);
  const out = results.map((r) => {
    const cs = evaluate(r);
    const failed = cs.filter((c) => !c.pass).map((c) => c.label);
    return `${allPass(cs) ? '✓' : '✗'} ${label(r)} · vencidas ${fmt(r.accounts.expired)} · sin débito ${r.accounts.confirmExpired} · retenido máx. ${pct(r.accounts.maxHeld, r.totalAmount)} · rps A/B ${r.providers.A.maxRps}/${r.providers.B.maxRps} · ${sec(r.durationMs)}${failed.length ? `\n    incumple: ${failed.join('; ')}` : ''}`;
  });
  out.push('', `Hipótesis ${v.confirmed ? 'CONFIRMADA' : 'NO CONFIRMADA'}.`, ...v.reasons.map((r) => `- ${r}`));
  return out.join('\n');
}
