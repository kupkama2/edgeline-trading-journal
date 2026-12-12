/**
 * What a coach drew on his own chart, copied onto ours: trendlines, rays, arrows, projected paths, boxes that
 * start and end at a time, and his text labels. Read off his screenshot by the hourly run and saved as
 * `drawings` on a call item (calls/<date>__<source>, per instrument) or on a trade. Flat levels and zones stay
 * levels; drawings are what a level cannot say.
 *
 * Prices are read off his price axis (exact when tagged, otherwise worked out from the axis); times off the
 * time axis and the candle spacing, so a point can be a few candles out. A drawing marked `approx` is dashed.
 */
export type DrawingKind = "line" | "ray" | "arrow" | "path" | "box" | "text";
export interface DrawingPoint {
  /** ISO UTC. */
  t: string;
  p: number;
}
export interface CoachDrawing {
  kind: DrawingKind;
  /** line/ray/arrow: 2 points; path: 2 or more; box: 2 opposite corners; text: 1. */
  points: DrawingPoint[];
  /** His words on or beside it: "sweep then up", "invalidation". */
  label?: string;
  /** Not given exactly: worked out from the axes. */
  approx?: boolean;
  /** Which way he leans with it, for its colour: green for up, red for down, the coach's colour otherwise. */
  tone?: "up" | "down";
}
const KINDS: DrawingKind[] = ["line", "ray", "arrow", "path", "box", "text"];
const NEED: Record<DrawingKind, number> = { line: 2, ray: 2, arrow: 2, path: 2, box: 2, text: 1 };

/** The drawings in a doc's `drawings` field. Anything malformed is dropped rather than guessed at. */
export function parseDrawings(raw: unknown): CoachDrawing[] {
  if (!Array.isArray(raw)) return [];
  const out: CoachDrawing[] = [];
  for (const d of raw) {
    const x = d as Record<string, unknown> | null;
    if (!x || !KINDS.includes(x.kind as DrawingKind) || !Array.isArray(x.points)) continue;
    const kind = x.kind as DrawingKind;
    const points: DrawingPoint[] = [];
    for (const p of x.points as unknown[]) {
      const q = p as Record<string, unknown> | null;
      const price = typeof q?.p === "number" ? q.p : Number(q?.p);
      if (typeof q?.t !== "string" || !Number.isFinite(Date.parse(q.t)) || !Number.isFinite(price) || price <= 0) continue;
      points.push({ t: q.t, p: price });
    }
    if (points.length < NEED[kind]) continue;
    const dr: CoachDrawing = { kind, points: kind === "path" ? points : points.slice(0, NEED[kind]) };
    if (typeof x.label === "string" && x.label.trim()) dr.label = x.label.trim().slice(0, 60);
    if (x.approx === true) dr.approx = true;
    if (x.tone === "up" || x.tone === "down") dr.tone = x.tone;
    out.push(dr);
  }
  return out;
}

/** A drawing as the chart takes it: points in seconds, a colour, dashed or not. */
export interface ChartDrawing {
  kind: DrawingKind;
  points: { time: number; price: number }[];
  label?: string;
  color: string;
  dashed?: boolean;
}
export function toChartDrawings(list: CoachDrawing[], color: string, up: string, down: string): ChartDrawing[] {
  return list.map((d) => ({
    kind: d.kind,
    points: d.points.map((p) => ({ time: Math.floor(Date.parse(p.t) / 1000), price: p.p })),
    ...(d.label ? { label: d.label } : {}),
    color: d.tone === "up" ? up : d.tone === "down" ? down : color,
    ...(d.approx ? { dashed: true } : {}),
  }));
}
