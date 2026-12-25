import { useEffect, useMemo, useRef, useState } from "react";
import { fmtR } from "@shared/metrics";

/**
 * Cumulative R, trade by trade. Drawn at the size it is shown, so nothing is
 * stretched: a plain line, break-even dashed, the start and the end named at
 * the edges, and the trade under the pointer read out.
 */
export function Spark({
  curve,
  up,
  className = "h-16 w-full",
}: {
  curve: number[];
  up: boolean;
  /** The drawn height, as a class. */
  className?: string;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const geom = useMemo(() => {
    const { w, h } = size;
    if (curve.length < 2 || w < 10 || h < 10) return null;
    const lo = Math.min(0, ...curve);
    const hi = Math.max(0, ...curve);
    const span = hi - lo || 1;
    const pad = 4;
    // Room on the right for the end label.
    const right = w - 52;
    const x = (i: number) => (i / (curve.length - 1)) * right;
    const y = (v: number) => pad + (1 - (v - lo) / span) * (h - pad * 2);
    return { pts: curve.map((v, i) => [x(i), y(v)] as const), zero: y(0), right, x, y };
  }, [curve, size]);

  const stroke = up ? "stroke-gain" : "stroke-loss";
  const last = curve[curve.length - 1];
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geom) return;
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - box.left) / geom.right) * (curve.length - 1));
    setAt(i >= 0 && i < curve.length ? i : null);
  };

  return (
    <div ref={host} className={`relative ${className}`} data-testid="score-spark">
      {geom && (
        <svg width={size.w} height={size.h} className="block" onPointerMove={pick} onPointerLeave={() => setAt(null)} aria-label={`Cumulative R over ${curve.length} trades, now ${fmtR(last)}`} role="img">
          <line x1={0} x2={geom.right} y1={geom.zero} y2={geom.zero} className="stroke-border" strokeDasharray="3 4" />
          <polyline points={geom.pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")} fill="none" className={stroke} strokeWidth={1.5} strokeLinejoin="round" />
          <text x={geom.right + 6} y={Math.min(size.h - 2, Math.max(10, geom.pts[geom.pts.length - 1][1] + 4))} className={`font-mono text-[11px] ${up ? "fill-gain" : "fill-loss"}`}>
            {fmtR(last)}
          </text>
          <text x={geom.right + 6} y={Math.min(size.h - 2, Math.max(10, geom.zero + 4))} className="fill-muted-foreground font-mono text-[11px]" opacity={Math.abs(geom.zero - geom.pts[geom.pts.length - 1][1]) < 12 ? 0 : 1}>
            0R
          </text>
          {at != null && (
            <>
              <line x1={geom.pts[at][0]} x2={geom.pts[at][0]} y1={0} y2={size.h} className="stroke-muted-foreground/40" />
              <circle cx={geom.pts[at][0]} cy={geom.pts[at][1]} r={2.5} className={up ? "fill-gain" : "fill-loss"} />
            </>
          )}
        </svg>
      )}
      {at != null && geom && (
        <span className="pointer-events-none absolute top-0 rounded bg-background/90 px-1 font-mono text-[11px] text-muted-foreground" style={{ left: Math.min(Math.max(0, geom.pts[at][0] - 40), geom.right - 80) }}>
          trade {at + 1} · {fmtR(curve[at])}
        </span>
      )}
    </div>
  );
}
