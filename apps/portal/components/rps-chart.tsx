'use client';

import { memo } from 'react';

export interface RpsChartProps {
  label: string;
  series: { t: number; calls: number }[];
  limit: number;
  color: string;
  maxRps: number;
}

const W = 600;
const H = 140;
const WINDOW = 120; // segundos visibles

/** Barras de llamadas por segundo frente al cupo contractual. */
export const RpsChart = memo(function RpsChart({ label, series, limit, color, maxRps }: RpsChartProps) {
  const data = series.slice(-WINDOW);
  const top = Math.max(limit * 1.15, ...data.map((d) => d.calls), 1);
  const bw = W / WINDOW;
  const y = (v: number) => H - (v / top) * H;
  const last = data.at(-1)?.calls ?? 0;
  return (
    <figure className="rounded-lg border border-border bg-card p-3">
      <figcaption className="mb-2 flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted">
          ahora {last} rps · máx {maxRps} · cupo {limit}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full" role="img" aria-label={`${label}: pico ${maxRps} rps frente a un cupo de ${limit} rps`}>
        {data.map((d, i) => (
          <rect
            key={d.t}
            x={(WINDOW - data.length + i) * bw}
            y={y(d.calls)}
            width={Math.max(1, bw - 1)}
            height={H - y(d.calls)}
            fill={d.calls > limit ? 'var(--destructive)' : color}
          />
        ))}
        <line x1={0} x2={W} y1={y(limit)} y2={y(limit)} stroke="var(--destructive)" strokeDasharray="6 4" strokeWidth={1.5} />
        <text x={4} y={y(limit) - 4} fontSize={11} fill="var(--destructive)">
          cupo {limit} rps
        </text>
      </svg>
    </figure>
  );
});
