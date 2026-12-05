import type { EvaluationTrendPoint, RiskClass, SkillCategory } from "@skillforge/core";

export function RiskBadge({ risk }: { risk: RiskClass }) {
  const styles: Record<RiskClass, string> = {
    low: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    medium: "bg-sky-500/15 text-sky-400 border-sky-500/30",
    high: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    critical: "bg-rose-500/15 text-rose-400 border-rose-500/30",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-[11px] font-mono font-medium rounded border uppercase tracking-wider ${styles[risk]}`}
    >
      {risk} risk
    </span>
  );
}

export function CategoryPill({ category }: { category: SkillCategory }) {
  return (
    <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-mono rounded bg-slate-500/15 text-slate-300 border border-slate-500/25">
      {category}
    </span>
  );
}

export function DemoBadge() {
  return (
    <span
      title="Seeded sample fixture for local exploration"
      className="inline-flex items-center px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider rounded bg-amber-500/15 text-amber-400 border border-amber-500/30"
    >
      Demo Fixture
    </span>
  );
}

export interface RadarPoint {
  label: string;
  value: number;
}

export function RadarMetricsChart({ data, size = 296 }: { data: RadarPoint[]; size?: number }) {
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.23;
  const count = data.length;

  const pointAt = (idx: number, pct: number) => {
    const angle = (Math.PI * 2 * idx) / count - Math.PI / 2;
    const r = radius * (pct / 100);
    return {
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    };
  };

  const rings = [25, 50, 75, 100];
  const polygonPoints = data
    .map((d, i) => {
      const p = pointAt(i, Math.max(4, Math.min(100, d.value)));
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Evaluation dimensions radar chart"
      className="mx-auto select-none overflow-visible"
    >
      {rings.map((ring) => {
        const ringPts = data
          .map((_, i) => {
            const p = pointAt(i, ring);
            return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
          })
          .join(" ");
        return (
          <polygon
            key={ring}
            points={ringPts}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.14}
            strokeWidth={1}
          />
        );
      })}

      {data.map((_, i) => {
        const outer = pointAt(i, 100);
        return (
          <line
            key={`axis-${i}`}
            x1={cx}
            y1={cy}
            x2={outer.x}
            y2={outer.y}
            stroke="currentColor"
            strokeOpacity={0.15}
            strokeWidth={1}
          />
        );
      })}

      <polygon
        points={polygonPoints}
        fill="#f59e0b"
        fillOpacity={0.22}
        stroke="#f59e0b"
        strokeWidth={2}
      />

      {data.map((d, i) => {
        const p = pointAt(i, Math.max(4, Math.min(100, d.value)));
        const labelPos = pointAt(i, 138);
        return (
          <g key={d.label}>
            <circle cx={p.x} cy={p.y} r={3.5} fill="#fbbf24" />
            <text
              x={labelPos.x}
              y={labelPos.y}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="10"
              fill="currentColor"
              opacity={0.85}
              className="font-mono"
            >
              {d.label} ({Math.round(d.value)})
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function EvaluationTrendChart({ points }: { points: EvaluationTrendPoint[] }) {
  if (points.length === 0) {
    return (
      <div className="text-xs sf-muted py-4 text-center">
        Run at least one evaluation to build a version trend history.
      </div>
    );
  }
  const width = 560;
  const height = 140;
  const padX = 28;
  const padY = 20;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coord = (idx: number, val: number) => {
    const x = points.length === 1 ? padX + innerW / 2 : padX + (idx / (points.length - 1)) * innerW;
    const y = padY + innerH - (Math.max(0, Math.min(100, val)) / 100) * innerH;
    return { x, y };
  };

  const compositePath = points
    .map((p, i) => {
      const c = coord(i, p.compositeScore);
      return `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
    })
    .join(" ");

  const safetyPath = points
    .map((p, i) => {
      const c = coord(i, p.safety);
      return `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Evaluation score trend chart"
      className="w-full h-36 overflow-visible"
    >
      {[0, 50, 75, 100].map((val) => {
        const y = padY + innerH - (val / 100) * innerH;
        return (
          <g key={val}>
            <line
              x1={padX}
              y1={y}
              x2={width - padX}
              y2={y}
              stroke="currentColor"
              strokeOpacity={0.12}
              strokeDasharray="3 3"
            />
            <text
              x={padX - 6}
              y={y + 3}
              textAnchor="end"
              fontSize="9"
              fill="currentColor"
              opacity={0.6}
              className="font-mono"
            >
              {val}
            </text>
          </g>
        );
      })}
      {points.length > 1 && (
        <>
          <path d={compositePath} fill="none" stroke="#f59e0b" strokeWidth={2.2} />
          <path
            d={safetyPath}
            fill="none"
            stroke="#06b6d4"
            strokeWidth={1.8}
            strokeDasharray="5 3"
            strokeOpacity={0.95}
          />
        </>
      )}
      {points.map((p, i) => {
        const comp = coord(i, p.compositeScore);
        const safe = coord(i, p.safety);
        const step = points.length > 6 ? Math.ceil(points.length / 5) : 1;
        const showLabel = i === 0 || i === points.length - 1 || i % step === 0;
        return (
          <g key={p.evaluationId}>
            <title>
              {`v${p.skillVersion} (${p.benchmarkId}): composite=${p.compositeScore}, safety=${p.safety}, adapter=${p.adapterMode}`}
            </title>
            <circle cx={safe.x} cy={safe.y} r={5} fill="none" stroke="#06b6d4" strokeWidth={1.4} />
            <circle cx={comp.x} cy={comp.y} r={3.2} fill="#f59e0b" />
            {showLabel && (
              <text
                x={comp.x}
                y={height - 2}
                textAnchor="middle"
                fontSize="9"
                fill="currentColor"
                opacity={0.75}
                className="font-mono"
              >
                v{p.skillVersion} ({Math.round(p.compositeScore)})
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
