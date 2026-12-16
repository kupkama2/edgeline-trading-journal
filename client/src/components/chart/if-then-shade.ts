import type { IChartApi, ISeriesApi } from "lightweight-charts";
import type { PlanLink } from "@shared/plan-links";

/**
 * A coach's "this, then that" on the chart: the level price has to take as a line across with its condition
 * written on it ("if reclaim"), and an arrow from it to where it leads. Drawn just past the last candle, in the
 * coach levels' orange. One in focus is full; the others are faint.
 */
export interface IfThen extends PlanLink {
  dim?: boolean;
  /** Kept in view: the one a line of his notes points at. */
  focus?: boolean;
  ifTag?: string;
  thenTag?: string;
}
/** A price a line names that is not on the chart yet: a moving average at its value now. */
export interface IfThenMark {
  price: number;
  label: string;
}
const ORANGE = "255,152,0";

export class IfThenShade {
  private links: IfThen[] = [];
  private marks: IfThenMark[] = [];
  private lastBar: () => number = () => 0;
  private fmt: (p: number) => string = String;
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
  set(links: IfThen[], marks: IfThenMark[], lastBar: () => number, fmt: (p: number) => string) {
    this.links = links;
    this.marks = marks;
    this.lastBar = lastBar;
    this.fmt = fmt;
    this.redraw?.();
  }
  /** The link in focus is kept in view: its level and where it leads. */
  autoscaleInfo() {
    const prices = [...this.links.filter((l) => l.focus).flatMap((l) => [l.ifPrice, ...l.targets.slice(0, 1)]), ...this.marks.map((m) => m.price)];
    return prices.length ? { priceRange: { minValue: Math.min(...prices), maxValue: Math.max(...prices) } } : null;
  }
  paneViews() {
    return [
      {
        zOrder: () => "top" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context: c, bitmapSize, verticalPixelRatio: vr, horizontalPixelRatio: hr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; verticalPixelRatio: number; horizontalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              if (!s || !ts || (!this.links.length && !this.marks.length)) return;
              const W = bitmapSize.width;
              const sp = ts.options().barSpacing;
              const x0 = ts.logicalToCoordinate(this.lastBar() as never);
              c.font = `${Math.round(11 * vr)}px ui-sans-serif, system-ui, sans-serif`;
              c.textBaseline = "middle";
              // A moving average the line names: dashed (worked out, not his own price), named on the left.
              for (const m of this.marks) {
                if (this.links.some((l) => l.ifPrice === m.price || l.targets[0] === m.price)) continue;
                const y = s.priceToCoordinate(m.price);
                if (y == null) continue;
                const py = Math.round(y * vr) + 0.5;
                c.strokeStyle = `rgba(${ORANGE},0.9)`;
                c.lineWidth = Math.max(1, Math.round(hr));
                c.setLineDash([4 * hr, 3 * hr]);
                c.beginPath();
                c.moveTo(0, py);
                c.lineTo(W, py);
                c.stroke();
                c.setLineDash([]);
                const w = c.measureText(m.label).width + 8 * hr;
                c.fillStyle = `rgba(${ORANGE},1)`;
                c.fillRect(6 * hr, py - 8 * vr, w, 16 * vr);
                c.fillStyle = "rgba(20,20,24,1)";
                c.textAlign = "left";
                c.fillText(m.label, 10 * hr, py);
              }
              this.links.forEach((l, i) => {
                const y = s.priceToCoordinate(l.ifPrice);
                if (y == null) return;
                const k = l.dim ? 0.3 : 1;
                const py = Math.round(y * vr) + 0.5;
                // Each arrow in its own column past the last candle, kept on the pane.
                const x = Math.min(W - 70 * hr, Math.max(40 * hr, ((x0 ?? 0) + sp * 3 + i * 46) * hr));
                c.strokeStyle = `rgba(${ORANGE},${0.9 * k})`;
                c.fillStyle = `rgba(${ORANGE},${k})`;
                c.lineWidth = Math.max(1, Math.round((l.dim ? 1 : 2) * hr));
                c.setLineDash([]);
                c.beginPath();
                c.moveTo(0, py);
                c.lineTo(W, py);
                c.stroke();
                const tag = (text: string, at: number, yy: number, align: "left" | "right") => {
                  const w = c.measureText(text).width + 8 * hr;
                  const h = 16 * vr;
                  const left = align === "left" ? at : at - w;
                  c.fillStyle = `rgba(${ORANGE},${k})`;
                  c.fillRect(left, yy - h / 2, w, h);
                  c.fillStyle = "rgba(20,20,24,1)";
                  c.textAlign = "left";
                  c.fillText(text, left + 4 * hr, yy);
                };
                tag(l.ifTag ?? `if ${l.word}`, x - 6 * hr, py, "right");
                const to = l.targets[0];
                const ty = to != null ? s.priceToCoordinate(to) : null;
                if (to == null || ty == null) return;
                const pty = Math.round(ty * vr) + 0.5;
                const up = pty < py;
                c.strokeStyle = `rgba(${ORANGE},${0.7 * k})`;
                c.setLineDash([4 * hr, 3 * hr]);
                c.lineWidth = Math.max(1, Math.round(hr));
                c.beginPath();
                c.moveTo(0, pty);
                c.lineTo(W, pty);
                c.stroke();
                c.setLineDash([]);
                c.strokeStyle = `rgba(${ORANGE},${k})`;
                c.lineWidth = Math.max(1, Math.round(2 * hr));
                const head = 7 * hr;
                c.beginPath();
                c.moveTo(x, py);
                c.lineTo(x, pty + (up ? head : -head));
                c.stroke();
                c.fillStyle = `rgba(${ORANGE},${k})`;
                c.beginPath();
                c.moveTo(x, pty);
                c.lineTo(x - head * 0.7, pty + (up ? head : -head));
                c.lineTo(x + head * 0.7, pty + (up ? head : -head));
                c.closePath();
                c.fill();
                tag(`then ${l.thenTag ?? this.fmt(to)}`, x + 8 * hr, pty, "left");
              });
            }),
        }),
      },
    ];
  }
}
