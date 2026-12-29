// 基于原生 SVG 实现的双序列面积折线图组件（无外部图表库依赖），支持悬停十字准星提示。
import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/format";

export interface ChartPoint {
  label: string;
  a: number;
  b: number;
}

/** 双序列面积折线图，用于展示近 60 分钟入站/出站真实消息活动。 */
export function AreaChart({
  data,
  nameA,
  nameB,
  height = 200,
  className,
}: {
  data: ChartPoint[];
  nameA: string;
  nameB: string;
  height?: number;
  className?: string;
}) {
  const uid = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const vbW = 640;
  const vbH = height;
  const padL = 34;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = vbW - padL - padR;
  const innerH = vbH - padT - padB;

  const { maxVal, pathA, areaA, pathB, areaB, coords } = useMemo(() => {
    const peak = Math.max(4, ...data.map((d) => Math.max(d.a, d.b)));
    const niceMax = Math.ceil(peak / 4) * 4;
    const step = data.length > 1 ? innerW / (data.length - 1) : innerW;
    const pts = data.map((d, i) => ({
      x: padL + i * step,
      ya: padT + innerH - (d.a / niceMax) * innerH,
      yb: padT + innerH - (d.b / niceMax) * innerH,
      raw: d,
    }));
    const line = (key: "ya" | "yb") =>
      pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p[key].toFixed(1)}`).join(" ");
    const area = (key: "ya" | "yb") => {
      if (!pts.length) return "";
      const base = padT + innerH;
      return `${line(key)} L${pts[pts.length - 1].x.toFixed(1)},${base} L${pts[0].x.toFixed(1)},${base} Z`;
    };
    return {
      maxVal: niceMax,
      pathA: line("ya"),
      areaA: area("ya"),
      pathB: line("yb"),
      areaB: area("yb"),
      coords: pts,
    };
  }, [data, innerH, innerW]);

  const active = hoverIdx != null ? coords[hoverIdx] : null;
  const yTicks = [0, maxVal / 2, maxVal];

  return (
    <div className={cn("relative w-full select-none", className)}>
      <div className="mb-2.5 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-brand" />
          {nameA}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-success" />
          {nameB}
        </span>
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="h-auto w-full overflow-visible"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={`ga-${uid}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`gb-${uid}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--success)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--success)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {yTicks.map((tick) => {
            const y = padT + innerH - (tick / maxVal) * innerH;
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  x2={vbW - padR}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize="10"
                  fontFamily="var(--font-mono)"
                >
                  {tick}
                </text>
              </g>
            );
          })}
          {areaA && <path d={areaA} fill={`url(#ga-${uid})`} />}
          {areaB && <path d={areaB} fill={`url(#gb-${uid})`} />}
          {pathA && (
            <path d={pathA} fill="none" stroke="var(--brand)" strokeWidth="2" strokeLinejoin="round" />
          )}
          {pathB && (
            <path
              d={pathB}
              fill="none"
              stroke="var(--success)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          )}
          {coords.map((pt, idx) => {
            const showLabel = idx === 0 || idx === coords.length - 1 || idx % 4 === 0;
            return (
              <g key={idx}>
                {showLabel && (
                  <text
                    x={pt.x}
                    y={vbH - 6}
                    textAnchor={idx === 0 ? "start" : idx === coords.length - 1 ? "end" : "middle"}
                    fill="var(--muted-foreground)"
                    fontSize="10"
                    fontFamily="var(--font-mono)"
                  >
                    {pt.raw.label}
                  </text>
                )}
                <rect
                  x={pt.x - innerW / Math.max(coords.length * 2, 2)}
                  y={padT}
                  width={innerW / Math.max(coords.length, 1)}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              </g>
            );
          })}
          {active && (
            <g>
              <line
                x1={active.x}
                x2={active.x}
                y1={padT}
                y2={padT + innerH}
                stroke="var(--border-strong)"
                strokeDasharray="2 3"
              />
              <circle cx={active.x} cy={active.ya} r="3.5" fill="var(--brand)" stroke="var(--card)" strokeWidth="2" />
              <circle cx={active.x} cy={active.yb} r="3.5" fill="var(--success)" stroke="var(--card)" strokeWidth="2" />
            </g>
          )}
        </svg>
        {active && (
          <div
            style={{
              left: `${Math.min(78, Math.max(8, (active.x / vbW) * 100))}%`,
            }}
            className="pointer-events-none absolute top-1 -translate-x-1/2 rounded-lg border border-border-strong bg-popover px-2.5 py-1.5 text-xs shadow-md"
          >
            <div className="mb-1 font-mono text-[11px] text-muted-foreground">{active.raw.label}</div>
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-secondary-foreground">
                <span className="size-1.5 rounded-full bg-brand" />
                {nameA}
              </span>
              <span className="font-mono font-medium text-foreground tabular-nums">{active.raw.a}</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-secondary-foreground">
                <span className="size-1.5 rounded-full bg-success" />
                {nameB}
              </span>
              <span className="font-mono font-medium text-foreground tabular-nums">{active.raw.b}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
