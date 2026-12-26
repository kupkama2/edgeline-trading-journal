import { fmtMoney } from "@shared/metrics";
import { boxFrom } from "@shared/call-sheet-trades";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { POS_BLUE, POS_GREY } from "@/lib/position-colours";

/**
 * His trades drawn as his long / short position tool draws them: the target zone grey and the stop zone blue at
 * transparency 80, the entry a grey line across, the zone edges in their colours, and the tool's labels: the
 * target and the stop with their distance, the side and R in the middle. They stand past the last candle side by
 * side, never on one another: the one whose entry is nearest the price first, next to the candles, the farthest
 * last. One in focus is drawn full; the others kept on the chart are dimmer.
 */
export interface TradeBox {
  /** The trade it draws, when it is one: a double click on its box picks it. */
  id?: number;
  side: "long" | "short";
  entry: number;
  /** A coach's range to enter between: while it waits, the zones open from its edges and it is a band of its own. */
  range?: { lo: number; hi: number } | null;
  stop: number;
  target: number | null;
  /** When it was placed, ms; none for a ticket not sent yet. */
  from?: number | null;
  /** Its place in the row past the last candle: 0 next to the candles. */
  col?: number;
  /** A position on (filled): drawn as TradingView draws an open position, lines across with its size and P&L. */
  open?: {
    size: number;
    booked?: number | null;
    /** Partial targets: a share (of the position as opened) at its own price; size in coins when known. */
    partials?: { price: number; pct: number; size?: number }[];
    /** Partial stops: a share closed at its own price, the rest left on the main stop. */
    stops?: { price: number; pct: number; size?: number }[];
    /** The position's size as opened: the shares are of it. */
    initial?: number;
    /** The stop as first planned: R is measured from it, wherever the stop sits now. */
    initialStop?: number | null;
    /** Profit already taken: where (price), when (ms), how much of the position and what it paid. */
    taken?: { price: number; time: number; pct: number; pnl: number }[];
  } | null;
  /** The trade as it stands on the venue, where a change dragged on the chart waits to be confirmed: drawn dashed. */
  was?: { entry: number; stop: number; target: number | null } | null;
  dim?: boolean;
  /** What the trade is, said on its entry: the market, and each venue it is on with its size there. */
  tag?: TradeTag | null;
}
export interface TradeTag {
  name: string;
  venues: { mark: string; size: number | null }[];
}
const sizeText = (v: number) => String(Number(v.toPrecision(4)));
/** The tag's words: "ZEC ▲", then a venue's mark with its size each. */
export function tagCells(side: "long" | "short", tag: TradeTag): { head: string; venues: string[] } {
  return { head: `${tag.name} ${side === "long" ? "▲" : "▼"}`, venues: tag.venues.map((v) => (v.size != null && v.size > 0 ? `${v.mark} ${sizeText(v.size)}` : v.mark)) };
}

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const TARGET = rgb(POS_GREY);
const STOP = rgb(POS_BLUE);
const LINE = "120,123,134"; // #787B86, the tool's line colour
/** Money up and down. */
const UP = "8,153,129";
const DOWN = "242,54,69";
/** The open position's stop and target lines: the zone colours, lifted so they read on a dark chart. */
const STOP_LINE = "41,98,255";
const TARGET_LINE = "160,163,172";
/** Each box's width and the gap between two, in bars. */
const WIDTH = 12;
const GAP = 1;
/** Bars between the last candle (or an open position's tags) and the first box. */
const LEAD = 1;
/** The room past the last candle a row of n boxes needs, in bars. */
export const rowBars = (n: number) => (n ? LEAD + n * (WIDTH + GAP) : 0);

export class TradeBoxShade {
  private boxes: TradeBox[] = [];
  private lastBar: () => number = () => 0;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;

  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  private lastPrice: () => number | null = () => null;
  /** Managed on R and structure: every dollar figure on an open position is shown in R instead. */
  private rOnly = false;
  setROnly(on: boolean) {
    if (on === this.rOnly) return;
    this.rOnly = on;
    this.redraw?.();
  }
  /** A dollar figure, or in R mode the same figure in R of the trade's planned risk on its opened size. */
  private moneyOf(b: TradeBox, size: number, always = false) {
    const risk0 = b.open?.initialStop != null && b.open.initialStop !== b.entry ? Math.abs(b.entry - b.open.initialStop) : Math.abs(b.entry - b.stop);
    const base = b.open?.initial && b.open.initial > 0 ? b.open.initial : size;
    const riskUsd = risk0 * base;
    return (m: number) => {
      if (!this.rOnly && !always) return fmtMoney(m);
      if (!(riskUsd > 0)) return "—";
      const r = m / riskUsd;
      return `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(1)}R`;
    };
  }
  /** The pointer over the pane, in CSS pixels: a waiting box under it shows its prices, R and distances. */
  private hoverAt: { x: number; y: number } | null = null;
  /** Where each waiting box was last drawn, in CSS pixels. */
  private rects: { id?: number; x0: number; x1: number; top: number; bottom: number }[] = [];
  /** The trade whose waiting box is under a point, if any. */
  boxAt(x: number, y: number): number | null {
    for (const r of this.rects) if (r.id != null && x >= r.x0 && x <= r.x1 && y >= r.top - 4 && y <= r.bottom + 4) return r.id;
    return null;
  }
  /** Whether a point is on an open position: at one of its lines, or between its entry and the price now. */
  onOpen(y: number): boolean {
    const at = (price: number | null | undefined) => (price == null ? null : (this.series?.priceToCoordinate(price) ?? null));
    const last = at(this.lastPrice());
    return this.boxes.some((b) => {
      if (!b.open) return false;
      const entry = at(b.entry);
      if (entry != null && last != null && y >= Math.min(entry, last) && y <= Math.max(entry, last)) return true;
      return [b.entry, b.stop, b.target, ...(b.open.partials ?? []).map((p) => p.price), ...(b.open.stops ?? []).map((p) => p.price)].some((p) => {
        const line = at(p);
        return line != null && Math.abs(line - y) <= 10;
      });
    });
  }
  hover(at: { x: number; y: number } | null) {
    const same = at && this.hoverAt ? Math.abs(at.x - this.hoverAt.x) < 1 && Math.abs(at.y - this.hoverAt.y) < 1 : at === this.hoverAt;
    if (same) return;
    this.hoverAt = at;
    if (this.boxes.some((b) => !b.open)) this.redraw?.();
  }
  /** Bars past the last candle kept for an open position's tags: the waiting boxes start after them. */
  private skip = 0;
  set(boxes: TradeBox[], lastBar: () => number, lastPrice: () => number | null = () => null, skip = 0) {
    this.boxes = boxes;
    this.skip = skip;
    this.lastBar = lastBar;
    this.lastPrice = lastPrice;
    this.redraw?.();
  }
  /**
   * An open position as TradingView shows it: the entry a solid line across, the stop and the target dashed across.
   * Past the last candle the open P&L is a band from the entry to the price, green or red. The tags are drawn on
   * top by `drawOpenTags`.
   */
  private drawOpen(c: CanvasRenderingContext2D, b: TradeBox, W: number, hr: number, vr: number) {
    const s = this.series;
    const ts = this.chart?.timeScale();
    if (!s || !ts) return;
    const k = b.dim ? 0.6 : 1;
    const across = (price: number, col: string, alpha: number, dash: boolean, width = 1) => {
      const y = s.priceToCoordinate(price);
      if (y == null) return;
      const lw = Math.max(1, Math.round(width * hr));
      const py = Math.round(y * vr) + (lw % 2 ? 0.5 : 0);
      c.strokeStyle = `rgba(${col},${alpha * k})`;
      c.lineWidth = lw;
      c.setLineDash(dash ? [5 * hr, 4 * hr] : []);
      c.beginPath();
      c.moveTo(0, py);
      c.lineTo(W, py);
      c.stroke();
      c.setLineDash([]);
    };
    across(b.stop, STOP_LINE, 0.95, true, 1.5);
    if (b.target != null) across(b.target, TARGET_LINE, 0.95, true, 1.5);
    for (const p of b.open?.partials ?? []) across(p.price, TARGET_LINE, 0.7, true, 1);
    for (const p of b.open?.stops ?? []) across(p.price, STOP_LINE, 0.7, true, 1);
    const last = this.lastPrice();
    const up = last != null && (last - b.entry) * (b.side === "long" ? 1 : -1) >= 0;
    across(b.entry, up ? UP : DOWN, 0.95, false, 2);
  }

  /** Where profit was taken: a dot on the candle and price of each fill, with its share and what it paid. */
  private drawTaken(c: CanvasRenderingContext2D, b: TradeBox, hr: number, vr: number) {
    const s = this.series;
    const ts = this.chart?.timeScale();
    const taken = b.open?.taken ?? [];
    if (!s || !ts || !taken.length) return;
    const k = b.dim ? 0.6 : 1;
    const first = s.dataByIndex(0, 0 as any);
    c.font = `600 ${Math.round(10.5 * vr)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    c.textBaseline = "middle";
    c.textAlign = "left";
    for (const p of taken) {
      const sec = Math.floor(p.time / 1000);
      if (!first || (first.time as number) > sec) continue;
      // The candle the fill happened in: the nearest bar, stepped back when it starts after the fill.
      let i = ts.timeToIndex(sec as any, true) as number | null;
      if (i == null) continue;
      const bar = s.dataByIndex(i);
      if (bar && (bar.time as number) > sec) i -= 1;
      const x = ts.logicalToCoordinate(i as any);
      const y = s.priceToCoordinate(p.price);
      if (x == null || y == null) continue;
      const px = Math.round(x * hr);
      const py = Math.round(y * vr);
      const r = 4.5 * hr;
      c.beginPath();
      c.arc(px, py, r, 0, Math.PI * 2);
      c.fillStyle = `rgba(${UP},${k})`;
      c.fill();
      c.lineWidth = Math.max(1, Math.round(1.5 * hr));
      c.strokeStyle = `rgba(255,255,255,${0.9 * k})`;
      c.stroke();
      const text = `${Math.round(p.pct)}%  ${this.moneyOf(b, b.open?.size ?? 0)(p.pnl)}`;
      const pad = 6 * hr;
      const w = c.measureText(text).width + 2 * pad;
      const h = Math.round(18 * vr);
      const lx = px + r + 4 * hr;
      c.fillStyle = `rgba(24,26,32,${0.92 * k})`;
      c.beginPath();
      c.roundRect(lx, py - h / 2, w, h, 4 * hr);
      c.fill();
      c.strokeStyle = `rgba(${UP},${0.8 * k})`;
      c.lineWidth = Math.max(1, Math.round(hr));
      c.stroke();
      c.fillStyle = `rgba(255,255,255,${0.95 * k})`;
      c.fillText(text, lx + pad, py + 0.5 * vr);
    }
  }

  /** The open position's tags, right-aligned by the price scale: SL and TP with what they pay, the entry with the size and P&L. */
  private drawOpenTags(c: CanvasRenderingContext2D, b: TradeBox, size: number, W: number, hr: number, vr: number) {
    const s = this.series;
    if (!s) return;
    const k = b.dim ? 0.6 : 1;
    const dir = b.side === "long" ? 1 : -1;
    const last = this.lastPrice();
    const risk = Math.abs(b.entry - b.stop);
    const pnlAt = (p: number) => (p - b.entry) * dir * size;
    const fmtMoney = this.moneyOf(b, size);
    const h = Math.round(22 * vr);
    const pad = 8 * hr;
    const radius = 5 * hr;
    c.font = `600 ${Math.round(11 * vr)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    c.textBaseline = "middle";
    c.textAlign = "left";
    const xL = this.chart?.timeScale().logicalToCoordinate((this.lastBar() + 1) as any);
    const left = xL == null ? 0 : Math.max(0, Math.round(xL * hr) + 6 * hr);
    /** A pill of cells [text, fill] just past the last candle, centred on y, with a thin outline. */
    const tag = (y: number, cells: [string, string][]) => {
      const ws = cells.map(([t]) => c.measureText(t).width + 2 * pad);
      const total = ws.reduce((a, w) => a + w, 0);
      // Just past the last candle, in the room kept there; against the price scale when the view ends earlier.
      let x = Math.min(left, W - total - 6 * hr);
      const top = Math.round(y - h / 2);
      const x0 = x;
      // A soft shadow lifts the tag off whatever is under it.
      c.save();
      c.shadowColor = `rgba(0,0,0,${0.55 * k})`;
      c.shadowBlur = 8 * hr;
      c.shadowOffsetY = 2 * vr;
      c.fillStyle = "rgba(0,0,0,1)";
      c.beginPath();
      c.roundRect(x, top, total, h, radius);
      c.fill();
      c.restore();
      c.save();
      c.beginPath();
      c.roundRect(x, top, total, h, radius);
      c.clip();
      cells.forEach(([text, fill], i) => {
        c.fillStyle = fill;
        c.fillRect(x, top, ws[i] + 1, h);
        c.fillStyle = `rgba(255,255,255,${0.96 * k})`;
        c.fillText(text, x + pad, top + h / 2 + 0.5 * vr);
        x += ws[i];
      });
      c.restore();
      c.strokeStyle = `rgba(255,255,255,${0.22 * k})`;
      c.lineWidth = Math.max(1, Math.round(hr));
      c.beginPath();
      c.roundRect(x0 + 0.5, top + 0.5, total - 1, h - 1, radius);
      c.stroke();
    };
    const yOf = (p: number) => {
      const y = s.priceToCoordinate(p);
      return y == null ? null : y * vr;
    };
    const ye = yOf(b.entry);
    if (ye == null) return;
    // Every tag at its price, then spread apart so none lies on another: the entry's stays put, the rest step away from it.
    const gap = h + 3 * vr;
    const dark = `rgba(24,26,32,${0.94 * k})`;
    const parts = b.open?.partials ?? [];
    // What a part pays, from its own size when known; the main order takes what the parts leave of what is on now.
    const partPnl = (p: { price: number; pct: number; size?: number }) => (p.size != null ? (p.price - b.entry) * dir * p.size : (pnlAt(p.price) * p.pct) / 100);
    const leftOf = (ps: { pct: number; size?: number }[]) => {
      const sized = ps.every((p) => p.size != null);
      const restSize = sized ? Math.max(0, size - ps.reduce((a, p) => a + (p.size ?? 0), 0)) : null;
      const base = b.open?.initial && b.open.initial > 0 ? b.open.initial : size;
      return { size: restSize, pct: restSize != null && base > 0 ? (restSize / base) * 100 : Math.max(0, 100 - ps.reduce((a, p) => a + p.pct, 0)) };
    };
    const rest = leftOf(parts);
    const restPnl = (price: number, r: { size: number | null; pct: number }, any: boolean) => (!any ? pnlAt(price) : r.size != null ? (price - b.entry) * dir * r.size : (pnlAt(price) * r.pct) / 100);
    const tags: { y: number; cells: [string, string][] }[] = [];
    // The stop and target say what they come to in R of the planned risk, not dollars: a stop moved wider reads
    // past −1R, one at breakeven 0R. The dollars are the same R at whatever size the trade was.
    const inR = this.moneyOf(b, size, true);
    const sparts = b.open?.stops ?? [];
    const srest = leftOf(sparts);
    const ys = yOf(b.stop);
    if (ys != null) tags.push({ y: ys, cells: [["SL", `rgba(${STOP},${k})`], ...(sparts.length ? ([[`${Math.round(srest.pct)}%`, dark]] as [string, string][]) : []), [inR(restPnl(b.stop, srest, sparts.length > 0)), dark]] });
    for (const p of sparts) {
      const y = yOf(p.price);
      if (y != null) tags.push({ y, cells: [["SL", `rgba(${STOP},${0.8 * k})`], [`${Math.round(p.pct)}%`, dark], [inR(partPnl(p)), dark]] });
    }
    // With partials, the target takes what they leave: its tag says how much, and each partial pays its share.
    const yt = b.target != null ? yOf(b.target) : null;
    if (yt != null) tags.push({ y: yt, cells: [["TP", `rgba(${TARGET},${k})`], ...(parts.length ? ([[`${Math.round(rest.pct)}%`, dark]] as [string, string][]) : []), [inR(restPnl(b.target!, rest, parts.length > 0)), dark]] });
    for (const p of parts) {
      const y = yOf(p.price);
      if (y != null) tags.push({ y, cells: [["TP", `rgba(${TARGET},${0.8 * k})`], [`${Math.round(p.pct)}%`, dark], [inR(partPnl(p)), dark]] });
    }
    const above = tags.filter((t) => t.y < ye).sort((a, b2) => b2.y - a.y);
    const below = tags.filter((t) => t.y >= ye).sort((a, b2) => a.y - b2.y);
    let edge = ye;
    for (const t of above) edge = t.y = Math.min(t.y, edge - gap);
    edge = ye;
    for (const t of below) edge = t.y = Math.max(t.y, edge + gap);
    for (const t of tags) tag(t.y, t.cells);
    const pnl = last != null ? pnlAt(last) : null;
    const up = pnl != null && pnl >= 0;
    // R as planned: against the first stop, not the one it has been moved to.
    const risk0 = b.open?.initialStop != null && b.open.initialStop !== b.entry ? Math.abs(b.entry - b.open.initialStop) : risk;
    const r = pnl != null && risk0 > 0 ? `${(((last! - b.entry) * dir) / risk0).toFixed(1)}R` : null;
    // The side and size are plain from the chart: the entry's tag is what it stands at, in dollars and R, or R alone.
    const named = b.tag ? tagCells(b.side, b.tag) : null;
    tag(ye, [
      ...(named ? ([[named.head, `rgba(${dir > 0 ? UP : DOWN},${k})`], ...named.venues.map((v) => [v, dark] as [string, string])] as [string, string][]) : []),
      [pnl == null ? "—" : this.rOnly ? (r ? (r.startsWith("-") ? `−${r.slice(1)}` : `+${r}`) : "—") : r ? `${fmtMoney(pnl)}  ${r}` : fmtMoney(pnl), `rgba(${up ? UP : DOWN},${k})`],
      // Banked by partials already taken, here or on the venue.
      ...(b.open?.booked != null ? ([[`✓ ${fmtMoney(b.open.booked)}`, dark]] as [string, string][]) : []),
    ]);
  }

  /** A trade waiting to fill, in the space to the right of the last candle; the picked one gets handles on what can be dragged. */
  private drawWaiting(c: CanvasRenderingContext2D, b: TradeBox, W: number, hr: number, vr: number, last: number, fade: number) {
    const s = this.series;
    const ts = this.chart?.timeScale();
    if (!s || !ts) return;
    const i0 = last + LEAD + this.skip + (b.col ?? 0) * (WIDTH + GAP);
    const i1 = i0 + WIDTH;
    const xa = ts.logicalToCoordinate(i0 as any);
    const xb = ts.logicalToCoordinate(i1 as any);
    const yE = s.priceToCoordinate(b.entry);
    const yS = s.priceToCoordinate(b.stop);
    if (xa == null || xb == null || yE == null || yS == null) return;
    const x0 = Math.max(0, Math.round(xa * hr));
    const x1 = Math.min(W, Math.round(xb * hr));
    if (x1 - x0 < 2) return;
    const k = b.dim ? fade : 1;
    const zone = (ya: number, yb: number, col: string) => {
      const top = Math.round(Math.min(ya, yb) * vr);
      const h = Math.max(1, Math.round(Math.abs(yb - ya) * vr));
      c.fillStyle = `rgba(${col},${0.2 * k})`;
      c.fillRect(x0, top, x1 - x0, h);
    };
    const line = (y: number, col: string, a: number) => {
      const py = Math.round(y * vr) + 0.5;
      c.strokeStyle = `rgba(${col},${a * k})`;
      c.lineWidth = Math.max(1, Math.round(hr));
      c.setLineDash([]);
      c.beginPath();
      c.moveTo(x0, py);
      c.lineTo(x1, py);
      c.stroke();
    };
    // The trade as it stands, under the change: its zones outlined, dashed, barely filled.
    if (b.was) {
      const ghost = (pa: number | null, pb: number | null, col: string) => {
        const ya = pa != null ? s.priceToCoordinate(pa) : null;
        const yb = pb != null ? s.priceToCoordinate(pb) : null;
        if (ya == null || yb == null) return;
        const top = Math.round(Math.min(ya, yb) * vr);
        const h = Math.max(1, Math.round(Math.abs(yb - ya) * vr));
        c.fillStyle = `rgba(${col},0.06)`;
        c.fillRect(x0, top, x1 - x0, h);
        c.strokeStyle = `rgba(${col},0.9)`;
        c.lineWidth = Math.max(1, Math.round(hr));
        c.setLineDash([4 * hr, 3 * hr]);
        c.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, h - 1);
        c.setLineDash([]);
      };
      ghost(b.was.entry, b.was.stop, STOP);
      ghost(b.was.entry, b.was.target, LINE);
    }
    const yT = b.target != null ? s.priceToCoordinate(b.target) : null;
    const from = (price: number) => s.priceToCoordinate(boxFrom({ entry: b.entry, range: b.range, ahead: true }, price)) ?? yE;
    zone(from(b.stop), yS, STOP);
    if (yT != null && b.target != null) zone(from(b.target), yT, TARGET);
    line(yS, STOP, 1);
    if (yT != null) line(yT, TARGET, 1);
    const yHi = b.range ? s.priceToCoordinate(b.range.hi) : null;
    const yLo = b.range ? s.priceToCoordinate(b.range.lo) : null;
    if (yHi != null && yLo != null) {
      zone(yHi, yLo, LINE);
      line(yHi, LINE, 1);
      line(yLo, LINE, 1);
    } else line(yE, LINE, 1);
    // Just the box until the pointer is on it (or it is the one being set up): then the tool's labels.
    const yAll = [yE, yS, ...[yT, yHi, yLo].filter((y) => y != null)];
    this.rects.push({ id: b.id, x0: x0 / hr, x1: x1 / hr, top: Math.min(...yAll), bottom: Math.max(...yAll) });
    const h = this.hoverAt;
    const over = !!h && h.x * hr >= x0 && h.x * hr <= x1 && h.y >= Math.min(...yAll) - 4 && h.y <= Math.max(...yAll) + 4;
    // What it is, always: the market and side, and each venue with its size. Hollow: it waits.
    const named = b.tag ? tagCells(b.side, b.tag) : null;
    if (named) {
      const side = b.side === "long" ? UP : DOWN;
      const ka = Math.max(k, 0.9);
      c.font = `600 ${Math.round(11 * vr)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      c.textAlign = "left";
      c.textBaseline = "middle";
      const pad = 6 * hr;
      const texts = [named.head, ...named.venues];
      const ws = texts.map((t) => c.measureText(t).width + 2 * pad);
      const total = ws.reduce((p, w) => p + w, 0);
      const th = Math.round(18 * vr);
      let x = Math.max(2, Math.min(x0, W - total - 4 * hr));
      const top = Math.round(yE * vr - th / 2);
      const xs = x;
      c.save();
      c.beginPath();
      c.roundRect(x, top, total, th, 4 * hr);
      c.clip();
      texts.forEach((t, i) => {
        c.fillStyle = `rgba(24,26,32,${0.94 * ka})`;
        c.fillRect(x, top, ws[i] + 1, th);
        c.fillStyle = i === 0 ? `rgba(${side},${ka})` : `rgba(255,255,255,${0.9 * ka})`;
        c.fillText(t, x + pad, top + th / 2 + 0.5 * vr);
        x += ws[i];
      });
      c.restore();
      c.strokeStyle = `rgba(${side},${0.85 * ka})`;
      c.lineWidth = Math.max(1, Math.round(hr));
      c.beginPath();
      c.roundRect(xs + 0.5, top + 0.5, total - 1, th - 1, 4 * hr);
      c.stroke();
    }
    if (b.dim && !over) return;
    // The tool's labels, centred on the part of the box on screen.
    const cx = (x0 + x1) / 2;
    const risk = Math.abs(b.entry - b.stop);
    const pct = (p: number) => `${((Math.abs(p - b.entry) / b.entry) * 100).toFixed(2)}%`;
    const tag = (y: number, text: string, bg: string, where: "above" | "below" | "middle") => {
      c.font = `${Math.round(11 * vr)}px sans-serif`;
      const w = c.measureText(text).width + 8 * hr;
      const h = 16 * vr;
      const py = y * vr;
      // Kept whole inside the pane, however little of the box is on screen.
      const lx = Math.max(w / 2 + 2, Math.min(cx, W - w / 2 - 2));
      const top = where === "above" ? py - h - 3 * vr : where === "below" ? py + 3 * vr : py - h / 2;
      c.fillStyle = `rgba(${bg},${k})`;
      c.beginPath();
      c.roundRect(lx - w / 2, top, w, h, 3 * hr);
      c.fill();
      c.fillStyle = `rgba(255,255,255,${k === 1 ? 1 : 0.75})`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(text, lx, top + h / 2);
    };
    const up = (y: number) => y < yE;
    if (yT != null && b.target != null) tag(yT, `${b.target} (${pct(b.target)})`, TARGET, up(yT) ? "above" : "below");
    tag(yS, `${b.stop} (${pct(b.stop)})`, STOP, up(yS) ? "above" : "below");
    const rr = b.target != null && risk > 0 ? ` ${(Math.abs(b.target - b.entry) / risk).toFixed(1)}R` : "";
    if (!named) tag(yE, `${b.side}${b.range ? ` ${b.range.lo}–${b.range.hi}` : ""}${rr}`, LINE, "middle");
    else if (rr) tag(yE, rr.trim(), LINE, "above");
    if (b.dim) return;
    // Handles: a white square ringed in the line's colour, at the box's edge, on each price that can be dragged.
    const hx = x1 < W - 6 * hr ? x1 : x0;
    const handle = (y: number, col: string) => {
      const sz = 9 * hr;
      const py = Math.round(y * vr);
      c.fillStyle = "#fff";
      c.strokeStyle = `rgb(${col})`;
      c.lineWidth = 2 * hr;
      c.beginPath();
      c.roundRect(hx - sz / 2, py - sz / 2, sz, sz, 2 * hr);
      c.fill();
      c.stroke();
    };
    handle(yS, STOP);
    if (yT != null) handle(yT, TARGET);
    if (!b.range) handle(yE, LINE);
  }

  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context: c, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; horizontalPixelRatio: number; verticalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              if (!s || !ts || !this.boxes.length) return;
              const last = this.lastBar();
              this.rects = [];
              // With one trade picked, the rest step back: it alone is drawn in full, on top.
              const picked = this.boxes.some((b) => !b.open && !b.dim);
              for (const b of this.boxes) if (!b.open && b.dim) this.drawWaiting(c, b, bitmapSize.width, hr, vr, last, picked ? 0.25 : 0.5);
            }),
        }),
      },
    ];
  }

  /** The open positions' layer: attach it after every other drawing, so nothing on the chart lies over it. */
  readonly top = {
    paneViews: () => [
      {
        // An open position lies over the candles and every other level, as TradingView's does: always in sight.
        zOrder: () => "top" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context: c, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; horizontalPixelRatio: number; verticalPixelRatio: number }) => {
              const open = [...this.boxes].filter((b) => b.open).sort((x, y) => Number(!!y.dim) - Number(!!x.dim));
              for (const b of open) this.drawOpen(c, b, bitmapSize.width, hr, vr);
              for (const b of open) this.drawTaken(c, b, hr, vr);
              for (const b of open) this.drawOpenTags(c, b, b.open!.size, bitmapSize.width, hr, vr);
              // The picked trade waiting to fill: over everything, open positions included.
              const last = this.lastBar();
              for (const b of this.boxes) if (!b.open && !b.dim) this.drawWaiting(c, b, bitmapSize.width, hr, vr, last, 1);
            }),
        }),
      },
    ],
  };
}
