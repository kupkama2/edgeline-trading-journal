/**
 * The owner's chart setup: which indicators are on and how they are drawn,
 * kept in this browser per account. Set in the Terminal, used by every chart
 * that is the Terminal's chart (a coach's trade, a coach's or a market's
 * levels on the Call Sheet).
 */
import { scopedKey } from "@/lib/scoped-storage";
import type { VwapFrom } from "@shared/indicators";

export type Indicators = { band: boolean; atr: boolean; atr20: boolean; read: boolean; squeeze: boolean; vol: boolean; ma: boolean; vp: boolean; lvl: boolean; vwap: boolean; oi: boolean; cvd: boolean; liqmap: boolean; liqest: boolean; acvd: boolean; tdelta: boolean; lsr: boolean; netpos: boolean; ema: boolean; bb: boolean; rsi: boolean; macd: boolean; stoch: boolean };
export const IND_KEY = () => scopedKey("edgeline.terminal.indicators.v1");
/**
 * The default setup, the owner's crypto chart: the band, volume, structure MAs, volume profile, daily levels, VWAP,
 * ATR and the Market Read. Compression, the flow pane (OI, CVD) and the liquidation heat are added from the list.
 */
export const DEFAULT_INDICATORS: Indicators = { band: true, atr: true, atr20: true, read: true, squeeze: false, vol: true, ma: true, vp: true, lvl: true, vwap: true, oi: false, cvd: false, liqmap: false, liqest: false, acvd: false, tdelta: false, lsr: false, netpos: false, ema: false, bb: false, rsi: false, macd: false, stoch: false };
/** Saved choices carry this; one saved before the defaults changed keeps its own picks but takes the new defaults for the rest. */
export const SETUP_VERSION = 2;
export const readIndicators = (): Indicators => {
  try {
    const v = JSON.parse(localStorage.getItem(IND_KEY()) ?? "{}");
    const out = { ...DEFAULT_INDICATORS };
    if (v.v !== SETUP_VERSION) for (const k of ["band", "atr", "read", "squeeze", "vol", "ma", "vp", "lvl", "vwap"] as const) if (typeof v[k] === "boolean") out[k] = v[k];
    if (v.v === SETUP_VERSION) for (const k of Object.keys(out) as (keyof Indicators)[]) if (typeof v[k] === "boolean") out[k] = v[k];
    return out;
  } catch {
    return { ...DEFAULT_INDICATORS };
  }
};
/** The band's flip and pullback marks: off by default (the slider in the indicator list brings them back). */
export const DEFAULT_MARK_SIZE = 0;
export const markSizeOf = (v: { markSize?: unknown; v?: unknown }): number => (v.v === SETUP_VERSION && typeof v.markSize === "number" && v.markSize >= 0 && v.markSize <= 2 ? v.markSize : DEFAULT_MARK_SIZE);
export const LOOK_KEY = () => scopedKey("edgeline.terminal.indicator-look.v1");
/** The part of the look every chart shares: the band marks' size and whether every line is labelled. */
export const vwapFromOf = (v: { vwapFrom?: unknown }): VwapFrom => (v.vwapFrom === "week" || v.vwapFrom === "month" ? v.vwapFrom : "day");
export const readChartLook = (): { markSize: number; labelAll: boolean; vwapFrom: VwapFrom } => {
  try {
    const v = JSON.parse(localStorage.getItem(LOOK_KEY()) ?? "{}");
    return { markSize: markSizeOf(v), labelAll: v.labelAll === true, vwapFrom: vwapFromOf(v) };
  } catch {
    return { markSize: DEFAULT_MARK_SIZE, labelAll: false, vwapFrom: "day" };
  }
};

/** The positioning panes (Coinalyze, summed across exchanges), in the order they are drawn under the flow panes. */
export const POS_PANES = ["acvd", "tdelta", "lsr", "netpos"] as const;
export type PosPane = (typeof POS_PANES)[number];

/** The common studies, drawn by components/chart/studies. */
export const STUDIES = ["ema", "bb", "rsi", "macd", "stoch"] as const;
export type Study = (typeof STUDIES)[number];
/** The ones with a pane of their own: the chart is taller by one for each. */
export const PANE_STUDIES = ["rsi", "macd", "stoch"] as const;
export type StudiesOn = Partial<Record<Study, boolean>>;
export const STUDY_INFO: Record<Study, [string, string]> = {
  ema: ["EMAs", "20, 50 and 200"],
  bb: ["Bollinger bands", "20 bars, 2 deviations"],
  rsi: ["RSI", "14, in a pane under the chart"],
  macd: ["MACD", "12, 26, 9, in a pane under the chart"],
  stoch: ["Stochastic", "14, 3, 3, in a pane under the chart"],
};
