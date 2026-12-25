/**
 * The drawing bar's icons, drawn here in the manner traders know from TradingView's bar: thin lines on a 28 grid,
 * a small ring where the tool is anchored. Each is a few lines: `p` strokes that stop short of the rings on their
 * points, `d` plain strokes, `r` lone rings, `t` letters.
 */
import type { ReactElement } from "react";

export type ToolIcon = (props: { className?: string }) => ReactElement;
type Pt = [number, number];
type Shape = {
  /** Lines through ringed points. */
  p?: Pt[][];
  d?: string;
  r?: Pt[];
  t?: [number, number, string, number?][];
  /** A filled shape. */
  f?: string;
  dash?: string;
};
const R = 2;

/** A line through points, broken where a ring sits on each. */
function rung(points: Pt[]): string {
  let d = "";
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const [ux, uy] = [((x1 - x0) / len) * R, ((y1 - y0) / len) * R];
    d += `M${(x0 + ux).toFixed(2)} ${(y0 + uy).toFixed(2)}L${(x1 - ux).toFixed(2)} ${(y1 - uy).toFixed(2)}`;
  }
  return d;
}
const icon = ({ p = [], d = "", r = [], t = [], f, dash }: Shape): ToolIcon => {
  const line = p.map(rung).join("") + d;
  const rings = Array.from(new Map([...p.flat(), ...r].map((q) => [q.join(), q])).values());
  return function Icon({ className }) {
    return (
      <svg viewBox="0 0 28 28" className={className} fill="none" stroke="currentColor" strokeWidth={1.1} strokeLinejoin="round" aria-hidden>
        {f && <path d={f} fill="currentColor" stroke="none" />}
        {line && <path d={line} />}
        {dash && <path d={dash} strokeDasharray="2 2" />}
        {rings.map(([x, y]) => (
          <circle key={`${x},${y}`} cx={x} cy={y} r={R} />
        ))}
        {t.map(([x, y, s, size]) => (
          <text key={`${x},${y}`} x={x} y={y} fontSize={size ?? 9} textAnchor="middle" fill="currentColor" stroke="none" fontFamily="inherit">
            {s}
          </text>
        ))}
      </svg>
    );
  };
};

const PITCH: Pt[] = [[6, 22], [10, 8], [21, 17]];
const pitch = (extra: string) => icon({ r: PITCH, d: `M10.8 9.8L20 15.4${extra}` });
const wave = (labels: string): ToolIcon => {
  const n = labels.length;
  const pts: Pt[] = Array.from({ length: n + 1 }, (_, i) => [4 + (20 * i) / n, i % 2 ? 11 - (i > 2 ? 1 : 0) : 21 - i]);
  return icon({ d: `M${pts.map((q) => q.join(" ")).join("L")}`, t: [[14, 7, labels, n > 4 ? 6.5 : 7.5]] });
};

export const ICONS = {
  /* cursors */
  cross: icon({ d: "M14 4v7M14 17v7M4 14h7M17 14h7", f: "M13.3 13.3h1.4v1.4h-1.4z" }),
  pointer: icon({ d: "M9 5l11 10h-6.5L17 22l-2.6 1.2-3.4-7L9 19z" }),
  eraser: icon({ d: "M16 6l6.5 6.5-9 9H9L5.5 18zM11 11l6.5 6.500M13 21.500h9" }),

  /* lines */
  "trend-line": icon({ p: [[[6, 22], [22, 6]]] }),
  ray: icon({ p: [[[6, 22], [15, 13]]], d: "M16.4 11.600L24 4" }),
  "info-line": icon({ p: [[[5, 22], [21, 6]]], d: "M17 16h7v7h-7zM20.5 19v2.500M20.5 17.500v.6" }),
  "extended-line": icon({ p: [[[10, 18], [18, 10]]], d: "M4 24l4.6-4.600M19.4 8.600L24 4" }),
  "trend-angle": icon({ p: [[[5, 22], [20, 7]]], d: "M7 22h16", dash: "M15 22a10 10 0 0 0-3-7" }),
  "horizontal-line": icon({ r: [[14, 14]], d: "M4 14h8M16 14h8" }),
  "horizontal-ray": icon({ r: [[7, 14]], d: "M9 14h15" }),
  "vertical-line": icon({ r: [[14, 14]], d: "M14 4v8M14 16v8" }),
  "cross-line": icon({ r: [[14, 14]], d: "M14 4v8M14 16v8M4 14h8M16 14h8" }),
  "parallel-channel": icon({ p: [[[5, 16], [18, 5]]], r: [[21, 13]], d: "M8 24L19.5 14.3" }),
  "regression-trend": icon({ p: [[[6, 20], [22, 10]]], d: "M5 14L20 4.500M8 25.500L23 16", }),
  "flat-top-bottom": icon({ p: [[[6, 12], [21, 5]]], r: [[21, 21]], d: "M5 21h14" }),
  "disjoint-channel": icon({ p: [[[6, 11], [21, 5]]], r: [[21, 23]], d: "M5 16.500l14.2 5.8" }),
  pitchfork: pitch("M7.5 20.700L24 7M12 8.500L20 3.500M22.5 15.500L25 13.5"),
  "schiff-pitchfork": pitch("M7.5 20.700L15.5 12.500L24 6M4.5 14v-4M12 8.500L20 3.5"),
  "modified-schiff-pitchfork": pitch("M7.5 20.700L15.5 12.500L24 6M4 13l4-3M12 8.500L20 3.5"),
  "inside-pitchfork": pitch("M7.5 20.700L15.5 12.500M13 14l9-7M15 17l9-7"),

  /* fib and gann */
  "fib-retracement": icon({ d: "M4 6h16M4 11h20M4 16.500h20M8 22h16", r: [[22, 6], [6, 22]] }),
  "trend-based-fib-extension": icon({ p: [[[6, 22], [11, 12], [15, 18]]], d: "M4 5h20M14 9h10M18 13h6" }),
  "fib-channel": icon({ p: [[[5, 14], [15, 5]]], d: "M8 19L21 7M11 23L24 11.5", r: [[7, 22]] }),
  "fib-time-zone": icon({ d: "M6 5v18M10 5v18M15 5v18M23 5v18" }),
  "fib-speed-resistance-fan": icon({ r: [[6, 22], [22, 6]], d: "M7.4 20.600L20.6 7.400M7 20L13 5M8 21L23 15" }),
  "trend-based-fib-time": icon({ p: [[[5, 22], [9, 12], [13, 18]]], d: "M16 5v18M19 5v18M24 5v18" }),
  "fib-circles": icon({ r: [[14, 14]], d: "M14 9a5 5 0 1 0 .01 0M14 5a9 9 0 1 0 .01 0" }),
  "fib-spiral": icon({ d: "M14 14c0-2 3-2 3 .5 0 3.5-6.5 3.5-6.5-1C10.5 8 20.5 8 20.5 15c0 8-15 8-15-2 0-4 3-7 6-8" }),
  "fib-speed-resistance-arcs": icon({ r: [[14, 21]], d: "M9 21a5 5 0 0 1 10 0M4.5 21a9.5 9.5 0 0 1 19 0M14 19V6" }),
  "fib-wedge": icon({ r: [[5, 22]], d: "M6.4 20.600L19 5M7 21.500L24 17M10 15.500a8 8 0 0 1 3 4.300M14 10.700a14 14 0 0 1 5.5 7.5" }),
  pitchfan: icon({ r: [[5, 22]], d: "M6 20L11 5M6.3 20.300L18 6M6.7 20.800L23 11M7 21.500L24 18" }),
  "gann-box": icon({ d: "M7.5 6h13M7.5 22h13M6 7.500v13M22 7.500v13M12 6v16M17 6v16M6 12h16M6 17h16", r: [[6, 22], [22, 6]] }),
  "gann-square-fixed": icon({ d: "M5 5h18v18H5zM5 23L23 5M5 14a9 9 0 0 1 9 9M5 5a18 18 0 0 1 18 18" }),
  "gann-square": icon({ d: "M7.5 22H22V7.500M6 20.500V6h14.500M7.4 20.600L20.6 7.400M6 14a8 8 0 0 1 8 8", r: [[6, 22], [22, 6]] }),
  "gann-fan": icon({ r: [[5, 22]], d: "M6.4 20.600L22 5M6 20L13 5M7 21L23 14M5 20V5M7 22h17" }),

  /* patterns */
  "xabcd-pattern": icon({ p: [[[4, 21], [9, 7], [14, 15], [19, 7], [24, 21]]], dash: "M6 20.500l6.5-4.500M15.5 16l7 4" }),
  "cypher-pattern": icon({ p: [[[4, 22], [9, 11], [14, 16], [20, 5], [24, 19]]], dash: "M6 21.500h15" }),
  "head-and-shoulders": icon({ d: "M3 21l4-8 3.5 5L14 6l3.5 12 3.5-5 4 8", dash: "M4 18.500h20" }),
  "abcd-pattern": icon({ p: [[[5, 21], [10, 8], [17, 18], [23, 6]]] }),
  "triangle-pattern": icon({ p: [[[5, 21], [9, 6], [15, 18], [19, 11]]], dash: "M10 5.500L25 14M7 21.500L25 14" }),
  "three-drives-pattern": icon({ d: "M4 23l4-8 2.5 4 4-9 2.5 4 5-10 2 5" }),
  "elliott-impulse": wave("12345"),
  "elliott-correction": wave("ABC"),
  "elliott-triangle": wave("ABCDE"),
  "elliott-double-combo": wave("WXY"),
  "elliott-triple-combo": wave("WXYXZ"),
  "cyclic-lines": icon({ d: "M5 5v18M11 5v18M17 5v18M23 5v18" }),
  "time-cycles": icon({ d: "M4 20a5 5 0 0 1 10 0M14 20a5 5 0 0 1 10 0M4 20h20" }),
  "sine-line": icon({ d: "M3 14c3.5-12 7.5-12 11 0s7.5 12 11 0" }),

  /* forecasting and measuring */
  "long-position": icon({ d: "M5 6h18M5 16h16M5 22h18M5 6v16", r: [[23, 16]], dash: "M9 13l4-4 4 4M13 9v6" }),
  "short-position": icon({ d: "M5 6h18M5 12h16M5 22h18M5 6v16", r: [[23, 12]], dash: "M9 15.500l4 4 4-4M13 19.500V13" }),
  "position-forecast": icon({ p: [[[5, 21], [20, 8]]], d: "M17 4h7v7" }),
  "bar-pattern": icon({ d: "M7 10v13M4.5 20H7M7 13h2.500M14 6v13M11.5 16H14M14 9h2.500M21 4v13M18.5 14H21M21 7h2.5" }),
  "ghost-feed": icon({ d: "M8 9v3M8 19v3M6 12h4v7H6z", dash: "M14.5 6v3M14.5 16v3M12.5 9h4v7h-4zM21 4v3M21 14v3M19 7h4v7h-4z" }),
  sector: icon({ p: [[[5, 21], [22, 7]]], r: [[23, 20]], d: "M7 21h14M23.5 9q1.5 5 .3 9" }),
  "anchored-vwap": icon({ d: "M7 18.500c4-9 8 2 11-5 1.5-3.5 3-5 6-5.500M5 5v13", r: [[5, 20]] }),
  "fixed-range-volume-profile": icon({ d: "M5 4v20M23 4v20M5 6h6v4H5zM5 10h12v4H5zM5 14h9v4H5zM5 18h5v4H5z" }),
  "anchored-volume-profile": icon({ d: "M5 4v13M5 6h8v4H5zM5 10h15v4H5zM7 20h17", r: [[5, 20]] }),
  "price-range": icon({ d: "M5 5h18M5 23h18M14 8v12M11 11l3-3.5 3 3.500M11 17l3 3.5 3-3.5" }),
  "date-range": icon({ d: "M5 5v18M23 5v18M8 14h12M11 11l-3.5 3 3.5 3M17 11l3.5 3-3.5 3" }),
  "date-and-price-range": icon({ d: "M5 5h16M5 5v16M23 7v16M7 23h16M14 8v12M8 14h12M12 10l2-2 2 2M18 12l2 2-2 2", }),

  /* brushes, arrows, shapes */
  brush: icon({ d: "M23.5 4.500c-5 2.5-9 6-11.5 10l2.5 2.500c4-2.5 7.5-6.5 9-12.500zM11 15.500c-3 0-4 2-4 4.5 0 1.5-1 2.5-2.5 2.5 4 1.5 9 .5 9-4.5" }),
  highlighter: icon({ d: "M18 4.500l5.5 5.5-9 9-5.5-5.500zM9 13.500L7.5 18 10 20.500l4.5-1.500M7.5 18L4 22.500h4.500l1.5-2" }),
  "arrow-marker": icon({ d: "M22.5 5.500L20.5 15l-2.5-2.500L8 22.5 5.5 20l10-10L13 7.500z" }),
  arrow: icon({ r: [[6, 22]], d: "M7.4 20.600L22 6M14.5 6H22v7.5" }),
  "arrow-mark-up": icon({ d: "M14 5l7 8h-4v10h-6V13H7z" }),
  "arrow-mark-down": icon({ d: "M14 23l7-8h-4V5h-6v10H7z" }),
  rectangle: icon({ d: "M8 6h12M8 22h12M6 8v12M22 8v12", r: [[6, 6], [22, 6], [6, 22], [22, 22]] }),
  "rotated-rectangle": icon({ p: [[[5, 13], [15, 5], [23, 15], [13, 23], [5, 13]]] }),
  path: icon({ p: [[[5, 21], [10, 9], [17, 17]]], d: "M18 15.200L23 6M19 7l4.2-1.5.8 4.5" }),
  circle: icon({ r: [[14, 14], [22, 14]], d: "M21.7 11.800a8 8 0 1 0 0 4.4" }),
  ellipse: icon({ r: [[14, 8.5], [14, 19.5]], d: "M16 8.700c5 .5 8 2.7 8 5.300s-3 4.8-8 5.300M12 8.700c-5 .5-8 2.7-8 5.300s3 4.8 8 5.3" }),
  polyline: icon({ p: [[[6, 20], [8, 7], [15, 13], [22, 8], [20, 22], [6, 20]]] }),
  triangle: icon({ p: [[[5, 21], [14, 6], [23, 21], [5, 21]]] }),
  arc: icon({ r: [[5, 20], [23, 20], [14, 8]], d: "M5.3 18C6 12 8.5 9 12 8.200M16 8.200c3.5.8 6 3.8 6.7 9.8" }),
  curve: icon({ r: [[5, 21], [23, 7]], d: "M7 20.800C16 20 21 16 22.7 9" }),
  "double-curve": icon({ r: [[5, 21], [23, 7]], d: "M7 21c9 0 5-14 14-14" }),

  /* words */
  text: icon({ d: "M7 9V6h14v3M14 6v16M11 22h6" }),
  note: icon({ r: [[6, 22]], d: "M7.5 20.500L12 16M10 5h13v11H10zM13 9h7M13 12h5" }),
  "price-note": icon({ r: [[6, 22]], d: "M7.5 20.500L12 16M9 6h15v10H9z", t: [[16.5, 13.8, "$", 8]] }),
  pin: icon({ d: "M14 24s7-7.5 7-13a7 7 0 1 0-14 0c0 5.5 7 13 7 13zM14 8.500a2.5 2.5 0 1 0 .01 0" }),
  callout: icon({ r: [[6, 23]], d: "M9 5h15v11H14l-6.6 5.700L9.5 16H9z" }),
  comment: icon({ d: "M5 6h18v12H11l-6 5z" }),
  "price-label": icon({ d: "M5 6h18v11H12l-4.5 5V17H5z", t: [[14, 14.5, "$", 8]] }),
  signpost: icon({ r: [[14, 22]], d: "M14 20v-6M6 5h13l4 4.5-4 4.500H6z" }),
  "flag-mark": icon({ d: "M8 24V5M8 6h13l-3 4.5 3 4.500H8" }),
  "font-icon": icon({ d: "M14 5a9 9 0 1 0 .01 0M9.5 16.500c2 3.5 7 3.5 9 0", f: "M10 11h1.600v2H10zM16.4 11H18v2h-1.600z" }),

  /* the chart itself */
  measure: icon({ d: "M18.5 4L24 9.5 9.5 24 4 18.500zM15.5 7l2 2M12.5 10l3 3M9.5 13l2 2M6.5 16l3 3" }),
  zoom: icon({ d: "M12 5a7 7 0 1 0 .01 0M17 17l6 6M12 9v6M9 12h6" }),
  "zoom-out": icon({ d: "M12 5a7 7 0 1 0 .01 0M17 17l6 6M9 12h6" }),
  magnet: icon({ d: "M7 5h4v9a3 3 0 0 0 6 0V5h4v9a7 7 0 0 1-14 0zM7 9h4M17 9h4" }),
  "magnet-strong": icon({ d: "M7 5h4v9a3 3 0 0 0 6 0V5h4v9a7 7 0 0 1-14 0zM7 9h4M17 9h4", f: "M7 5h4v4H7zM17 5h4v4h-4z" }),
  stay: icon({ d: "M17 5l4 4L10 20l-5 1 1-5zM14.5 7.500l4 4M16 16.500h8v6.500h-8zM17.8 16.500v-1.700a2.2 2.2 0 0 1 4.4 0v1.7" }),
  lock: icon({ d: "M7 13h14v10H7zM10 13V9.500a4 4 0 0 1 8 0V13M14 17v2.5" }),
  unlock: icon({ d: "M7 13h14v10H7zM10 13V8.500a4 4 0 0 1 7.8-1.200M14 17v2.5" }),
  eye: icon({ d: "M4 14c5-8.5 15-8.5 20 0-5 8.5-15 8.5-20 0zM14 11a3 3 0 1 0 .01 0" }),
  "eye-off": icon({ d: "M4 14c5-8.5 15-8.5 20 0-5 8.5-15 8.5-20 0zM14 11a3 3 0 1 0 .01 0M6 23L22 5" }),
  trash: icon({ d: "M6 8h16M11 8V5.500h6V8M8 8l1 15h10l1-15M12 12v7M16 12v7" }),
} satisfies Record<string, ToolIcon>;
export type IconName = keyof typeof ICONS;
