import type { Criterion } from '@poc/shared/domain';
import { Badge } from './ui/badge';

export function CriteriaTable({ criteria }: { criteria: Criterion[] }) {
  return (
    <div className="overflow-x-auto" aria-live="polite">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th className="py-2 pr-4">Criterio</th>
            <th className="py-2 pr-4">Valor</th>
            <th className="py-2 pr-4">Umbral</th>
            <th className="py-2 pr-4">Estado</th>
          </tr>
        </thead>
        <tbody>
          {criteria.map((c) => (
            <tr key={c.id} className="border-b border-border/60">
              <td className="py-2 pr-4">{c.label}</td>
              <td className="py-2 pr-4 tabular-nums">{c.value}</td>
              <td className="py-2 pr-4">{c.threshold}</td>
              <td className="py-2 pr-4">
                <Badge value={c.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
