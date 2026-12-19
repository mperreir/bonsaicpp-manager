import { fmtTps } from "../lib/api";
import type { LivePoint } from "../hooks/useStats";

/// Mini curve for a stat card: the shape of one series over the buffer,
/// scaled to its own min/max (shape only — the number beside it is the
/// value). Nulls break the line instead of bridging a gap.
export function Sparkline({ values, className }: { values: (number | null)[]; className?: string }) {
  const nums = values.filter((v): v is number => v != null && isFinite(v));
  if (values.length < 2 || nums.length < 2) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const W = 120, H = 32;
  const pt = (i: number, v: number) =>
    `${((i / (values.length - 1)) * W).toFixed(1)},${(H - 3 - ((v - min) / span) * (H - 6)).toFixed(1)}`;
  // Contiguous non-null runs, one polyline each.
  const runs: string[] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v != null && isFinite(v)) cur.push(pt(i, v));
    else if (cur.length) { if (cur.length > 1) runs.push(cur.join(" ")); cur = []; }
  });
  if (cur.length > 1) runs.push(cur.join(" "));
  if (runs.length === 0) return null;
  return (
    <svg className={`spark ${className ?? ""}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {runs.map((p, i) => <polyline key={i} points={p} />)}
    </svg>
  );
}

interface Row {
  top: number;
  h: number;
  get: (p: LivePoint) => number | null;
  max: number;
  line: string;
  area: string;
}

const W = 620, PAD_L = 68, PAD_R = 10;

/// Live speeds over the 60 s buffer, prefill on the top row and decode on
/// the bottom one — each on its OWN scale (a prefill is ~20× a decode, one
/// shared axis would flatten the decode line). The max of each row is
/// printed at its left, so the scales stay honest.
export function LiveChart({ points, prefillLabel, decodeLabel }: {
  points: LivePoint[];
  prefillLabel: string;
  decodeLabel: string;
}) {
  if (points.length < 2) return null;
  const t0 = points[0].at;
  const t1 = points[points.length - 1].at;
  if (t1 <= t0) return null;
  const x = (at: number) => PAD_L + ((at - t0) / (t1 - t0)) * (W - PAD_L - PAD_R);

  const rows: Row[] = [
    { top: 10, h: 62, get: (p) => p.prefill, max: 0, line: "series-prefill", area: "area-prefill" },
    { top: 94, h: 62, get: (p) => p.decode, max: 0, line: "series-decode", area: "area-decode" },
  ];
  for (const r of rows) {
    r.max = Math.max(1, ...points.map((p) => r.get(p) ?? 0)) * 1.12;
  }
  const y = (r: Row, v: number) => r.top + r.h - (v / r.max) * r.h;

  const paths = (r: Row) => {
    const segs: { d: string; a: string }[] = [];
    let run: [number, number][] = [];
    const flush = () => {
      if (run.length < 2) { run = []; return; }
      const d = run.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
      const base = r.top + r.h;
      const a = `${d} L${run[run.length - 1][0].toFixed(1)},${base} L${run[0][0].toFixed(1)},${base} Z`;
      segs.push({ d, a });
      run = [];
    };
    for (const p of points) {
      const v = r.get(p);
      if (v != null && isFinite(v)) run.push([x(p.at), y(r, v)]);
      else flush();
    }
    flush();
    return segs;
  };

  return (
    <svg className="livechart" viewBox={`0 0 ${W} 172`} role="img" aria-label={`${prefillLabel} / ${decodeLabel}`}>
      {rows.map((r, ri) => (
        <g key={ri}>
          {[0, 0.5, 1].map((f) => (
            <line key={f} className="gridline" x1={PAD_L} x2={W - PAD_R} y1={r.top + r.h - f * r.h} y2={r.top + r.h - f * r.h} />
          ))}
          <text className="chart-text" x={2} y={r.top + 11}>{fmtTps(r.max / 1.12)}</text>
          <text className="chart-text" x={2} y={r.top + r.h}>{fmtTps(0)}</text>
          {paths(r).map((s, i) => (
            <g key={i}>
              <path className={r.area} d={s.a} />
              <path className={r.line} d={s.d} />
            </g>
          ))}
        </g>
      ))}
      <line className="gridline" x1={PAD_L} x2={PAD_L} y1={6} y2={162} />
    </svg>
  );
}
