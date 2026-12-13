import type { IChartApi, ISeriesApi } from "lightweight-charts";
import type { AiSetup } from "@/lib/ai-setup";

/**
 * The chat's version of the setup as a position box, beside the trader's own: same width, just to its right, so
 * the two can be compared at a glance (how far the entry, the stop and the targets moved). With no position
 * drawn it stands just right of the last bar. Placed in bar numbers, so it can sit past the last candle.
 */
/** How a box is painted: the two zones' colours by side, how strong, dashed or solid, its caption, and where it stands with no drawing to stand beside. */
export interface BoxLook {
  rgb: (side: "long" | "short") => { risk: string; reward: string };
  fill: number;
  dashed: boolean;
  caption: string;
  /** "view": the right edge of what is on screen. "last": just past the last candle where there is room, else the right edge too. */
  stand: "view" | "last";
}
/** The position tool's own colours, his trades' and the AI's alike: the target zone grey, the stop zone blue, either side. */
const TRADE_RGB = () => ({ risk: "12,50,153", reward: "99,99,99" });
/** The AI's version: his trades' colours, lighter and dashed, captioned. */
const AI_LOOK: BoxLook = { rgb: TRADE_RGB, fill: 0.14, dashed: true, caption: "AI", stand: "view" };
/** The order ticket's trade, or the one in focus. */
export const TICKET_LOOK: BoxLook = {
  rgb: TRADE_RGB,
  fill: 0.24,
  dashed: false,
  caption: "",
  stand: "last",
};
/** A trade kept on the chart beside the one in focus: the same box, lighter. */
export const KEPT_LOOK: BoxLook = { ...TICKET_LOOK, fill: 0.12 };

export class AiSetupShade {
  constructor(private look: BoxLook = AI_LOOK) {}
  private setup: Pick<AiSetup, "side" | "entry" | "stop" | "targets"> | null = null;
  /** Where the trader's box is, in bar numbers (null: none drawn), and the last bar's number. */
  private place: () => { from: number; to: number } | null = () => null;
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
  set(setup: Pick<AiSetup, "side" | "entry" | "stop" | "targets"> | null, place: () => { from: number; to: number } | null, lastBar: () => number) {
    this.setup = setup;
    this.place = place;
    this.lastBar = lastBar;
    this.redraw?.();
  }
  update() {
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "top" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }: { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              const a = this.setup;
              if (!s || !ts || !a) return;
              const mine = this.place();
              // With no position of his drawn, the box takes the right edge of what is on screen.
              const view = ts.getVisibleLogicalRange();
              const width = mine ? Math.max(6, mine.to - mine.from) : view ? Math.max(8, (view.to - view.from) * 0.12) : 25;
              const from = this.look.stand === "last" ? (view ? Math.min(this.lastBar() + 2, view.to - width - 1) : this.lastBar() + 2) : mine ? Math.max(mine.from, mine.to) + 1 : view ? view.to - width - 1 : this.lastBar() + 3;
              // Whole bar numbers: the time scale answers 0 for a fraction of a bar.
              const x0 = ts.logicalToCoordinate(Math.round(from) as any);
              const x1 = ts.logicalToCoordinate(Math.round(from + width) as any);
              const yE = s.priceToCoordinate(a.entry);
              const yS = s.priceToCoordinate(a.stop);
              if (x0 == null || x1 == null || yE == null || yS == null) return;
              const X0 = Math.round(x0 * hr);
              const X1 = Math.round(x1 * hr);
              const W = Math.max(1, X1 - X0);
              const box = (y0: number, y1: number, rgb: string) => {
                const top = Math.round(Math.min(y0, y1) * vr);
                const h = Math.max(1, Math.round(Math.abs(y1 - y0) * vr));
                context.fillStyle = `rgba(${rgb},${this.look.fill})`;
                context.fillRect(X0, top, W, h);
                context.strokeStyle = `rgba(${rgb},0.8)`;
                context.lineWidth = Math.max(1, Math.round(hr));
                context.setLineDash(this.look.dashed ? [4 * hr, 3 * hr] : []);
                context.strokeRect(X0 + 0.5, top + 0.5, W - 1, h - 1);
              };
              const tint = this.look.rgb(a.side);
              box(yE, yS, tint.risk);
              const lastT = a.targets[a.targets.length - 1];
              const yT = lastT != null ? s.priceToCoordinate(lastT) : null;
              if (yT != null) box(yE, yT, tint.reward);
              // The entry, and each target but the last as a line inside the green.
              context.setLineDash([]);
              context.strokeStyle = "rgba(242,243,245,0.85)";
              context.beginPath();
              const yEp = Math.round(yE * vr) + 0.5;
              context.moveTo(X0, yEp);
              context.lineTo(X1, yEp);
              context.stroke();
              context.strokeStyle = `rgba(${tint.reward},0.8)`;
              for (const t of a.targets.slice(0, -1)) {
                const y = s.priceToCoordinate(t);
                if (y == null) continue;
                context.beginPath();
                context.moveTo(X0, Math.round(y * vr) + 0.5);
                context.lineTo(X1, Math.round(y * vr) + 0.5);
                context.stroke();
              }
              const rr = lastT != null ? Math.abs(lastT - a.entry) / Math.abs(a.entry - a.stop) : null;
              context.font = `${Math.round(10 * vr)}px sans-serif`;
              context.fillStyle = "rgba(242,243,245,0.9)";
              context.textBaseline = "bottom";
              context.fillText(`${this.look.caption ? `${this.look.caption} ` : ""}${a.side}${rr != null ? ` ${rr.toFixed(1)}R` : ""}`, X0 + 3 * hr, Math.round(Math.min(yE, yS, yT ?? yS) * vr) - 2 * vr);
            }),
        }),
      },
    ];
  }
}
