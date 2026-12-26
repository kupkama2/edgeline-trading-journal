/**
 * What the Call Sheet tells the reader about while they are elsewhere: a new
 * line in the feed (a call, a trade opened or closed), and a tracked trade
 * whose limit price, stop or target the market has just crossed. Each has a
 * key, so it is told once however often the sheet is read.
 */
import { FEED_KIND, feedKey, newsItems, type Feed } from "./call-sheet-desk";
import { entryRange, entryText, isInferred, tradeDir, tradeTime } from "./call-sheet-trades";
import { coachName, fmtCallPrice, hasT1, isHidden, isT1, isUntracked, lastPrice, type CallCtx, type CoachTrade } from "./call-sheet-view";

export interface CallAlert {
  key: string;
  title: string;
  body: string;
  /** Where a click on it goes, as the page's address after /calls. */
  to: string;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** Feed lines older than this are history, not news: a tab opened after a weekend does not ring for all of it. */
const FRESH_MS = 6 * 3600_000;

/** New feed lines from the coaches the reader is told about (the first tier, when there is one). */
export function feedAlerts(feed: Feed | null | undefined, ctx: CallCtx, dismissed: ReadonlySet<string>): CallAlert[] {
  return newsItems(feed, ctx, ctx.now - FRESH_MS, dismissed).main.map((i) => ({
    key: `feed|${feedKey(i)}`,
    title: [i.source ? coachName(ctx, i.source) : "", i.instrument ?? "", FEED_KIND[i.kind ?? ""] ?? "Update"].filter(Boolean).join(" · "),
    body: String(i.text ?? "").slice(0, 160),
    to: i.tradeId ? `traders/trade:${i.tradeId}` : "",
  }));
}

/** Which of a trade's prices the market is beyond right now: its limit (a fill), its stop, its target. */
export function tradeCrossing(t: CoachTrade, px: number | null): "fill" | "stop" | "target" | null {
  const dir = tradeDir(t);
  if (px == null || !dir || !isNum(t.entry)) return null;
  // An entry the scan worked out is not a limit the coach placed: nothing to ring for.
  if (t.status === "planned") {
    // A range is reached at the edge price comes to first.
    const z = entryRange(t);
    const at = z ? (dir > 0 ? z.hi : z.lo) : t.entry;
    return !isInferred(t, "entry") && (dir > 0 ? px <= at : px >= at) ? "fill" : null;
  }
  if (t.status !== "open") return null;
  if (isNum(t.stop) && (dir > 0 ? px <= t.stop : px >= t.stop)) return "stop";
  if (isNum(t.target) && (dir > 0 ? px >= t.target : px <= t.target)) return "target";
  return null;
}
const CROSS_WORD = { fill: "limit reached", stop: "stop hit", target: "target hit" } as const;

/** Tracked trades whose limit, stop or target price has been crossed. */
export function crossingAlerts(ctx: CallCtx): CallAlert[] {
  const t1 = hasT1(ctx);
  const out: CallAlert[] = [];
  for (const t of ctx.trades) {
    if (isHidden(ctx, t.source) || isUntracked(ctx, t) || (t1 && !isT1(ctx, t.source))) continue;
    const what = tradeCrossing(t, lastPrice(ctx.candles, t.instrument));
    if (!what) continue;
    const at = what === "fill" ? t.entry : what === "stop" ? t.stop : t.target;
    out.push({
      key: `cross|${t.id}|${what}|${at}`,
      title: `${coachName(ctx, t.source)} · ${t.instrument} ${t.side ?? ""} · ${CROSS_WORD[what]}`.replace(/\s+/g, " "),
      body: what === "fill" ? entryText(t) : isNum(at) ? fmtCallPrice(at, t.instrument) : "",
      to: `traders/trade:${t.id}`,
    });
  }
  return out;
}

/**
 * Trades that appeared in the last hours, open or waiting for a fill, whichever way they came in: written with a
 * feed line by the hourly scan, or straight from Discord by the intake, which writes none. The key is the one the
 * feed line for the same trade has, so a trade that has both is told once.
 */
export function openedAlerts(ctx: CallCtx): CallAlert[] {
  const t1 = hasT1(ctx);
  return ctx.trades
    .filter((t) => (t.status === "open" || (t.status === "planned" && !isInferred(t, "entry"))) && ctx.now - tradeTime(t) <= FRESH_MS)
    .filter((t) => !isHidden(ctx, t.source) && !isUntracked(ctx, t) && !(t1 && !isT1(ctx, t.source)))
    .map((t) => ({
      key: `feed|${["trade", "trade_open", t.id].join("|")}`,
      title: `${coachName(ctx, t.source)} · ${t.instrument} ${t.side ?? ""} · ${t.status === "planned" ? "limit placed" : "new trade"}`.replace(/\s+/g, " "),
      body: isNum(t.entry) ? `Entry ${entryText(t)}${isNum(t.stop) ? ` · stop ${fmtCallPrice(t.stop, t.instrument)}` : ""}${isNum(t.target) ? ` · target ${fmtCallPrice(t.target, t.instrument)}` : ""}` : "",
      to: `traders/trade:${t.id}`,
    }));
}
