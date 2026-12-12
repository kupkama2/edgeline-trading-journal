/**
 * The owner's chart setup: which indicators are on and how they are drawn,
 * kept in this browser per account. Set in the Terminal, used by every chart
 * that is the Terminal's chart (a coach's trade, a coach's or a market's
 * levels on the Call Sheet).
 */
import { scopedKey } from "@/lib/scoped-storage";

export type Indicators = { band: boolean; atr: boolean; read: boolean; squeeze: boolean; vol: boolean; ma: boolean; vp: boolean; lvl: boolean; vwap: boolean; oi: boolean; cvd: boolean; liqmap: boolean; liqest: boolean };
export const IND_KEY = () => scopedKey("edgeline.terminal.indicators.v1");
export const readIndicators = (): Indicators => {
  try {
    const v = JSON.parse(localStorage.getItem(IND_KEY()) ?? "{}");
    return { band: v.band !== false, atr: v.atr !== false, read: v.read !== false, squeeze: v.squeeze === true, vol: v.vol !== false, ma: v.ma !== false, vp: v.vp !== false, lvl: v.lvl !== false, vwap: v.vwap !== false, oi: v.oi !== false, cvd: v.cvd !== false, liqmap: v.liqmap !== false, liqest: v.liqest !== false };
  } catch {
    return { band: true, atr: true, read: true, squeeze: false, vol: true, ma: true, vp: true, lvl: true, vwap: true, oi: true, cvd: true, liqmap: true, liqest: true };
  }
};
export const LOOK_KEY = () => scopedKey("edgeline.terminal.indicator-look.v1");
/** The part of the look every chart shares: the band marks' size and whether every line is labelled. */
export const readChartLook = (): { markSize: number; labelAll: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(LOOK_KEY()) ?? "{}");
    return { markSize: v.markSize >= 0 && v.markSize <= 2 ? v.markSize : 1, labelAll: v.labelAll === true };
  } catch {
    return { markSize: 1, labelAll: false };
  }
};
