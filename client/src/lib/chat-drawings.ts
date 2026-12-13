/**
 * What the chat draws on a chart: lines, boxes and notes, added to the trader's own drawings of that market, so
 * they can be moved, restyled or deleted like any other, are synced with the account, and Ctrl+Z takes them back.
 * Kept apart from the drawing library so the chat does not load it.
 */
import { scopedKey } from "@/lib/scoped-storage";

/** Sent when drawings of a market were changed outside its chart: `detail.market`. */
export const DRAWINGS_EVENT = "edgeline:drawings";

/** As chart-drawings' drawingsMarket: BTCUSDT, BTC and a venue's own prefix are one market. */
export const chatMarket = (symbol: string) => symbol.toUpperCase().replace(/^.*:/, "").replace(/(USDT|USDC)$/, "") || symbol.toUpperCase();

type Item = { kind?: unknown; price?: unknown; priceTo?: unknown; from?: unknown; to?: unknown; label?: unknown; coach?: unknown; inferred?: unknown };

const PLAIN = "rgba(242,243,245,0.8)";
const COACH = "#f59e0b";
const MAGENTA = "#d500f9";
const DAY = 86_400;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
/** A date or time as said by the model, in chart seconds; null when it is not one. */
const when = (v: unknown): number | null => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};

/** The library's entries for what the chat's draw_on_chart tool was called with; what does not fit is dropped. */
export function chatDrawings(input: any, now = Date.now()): any[] {
  const items: Item[] = Array.isArray(input?.items) ? input.items.slice(0, 30) : [];
  const t = Math.floor(now / 1000);
  const tag = `${t.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const out: any[] = [];
  items.forEach((it, i) => {
    const price = num(it.price);
    if (price == null) return;
    const label = typeof it.label === "string" ? it.label.trim().slice(0, 40) : "";
    const coach = it.coach === true;
    const lineStyle = it.inferred === true ? "dashed" : "solid";
    const id = `chat-${tag}-${i}`;
    const at = when(it.from) ?? t;
    if (it.kind === "box") {
      const top = num(it.priceTo);
      if (top == null || top === price) return;
      const from = when(it.from) ?? t - 7 * DAY;
      const to = Math.max(when(it.to) ?? t + 2 * DAY, from + 3600);
      const c = coach ? MAGENTA : PLAIN;
      out.push({
        id,
        kind: "rectangle",
        ...(label ? { text: label } : {}),
        points: [
          { time: from, price: Math.max(price, top) },
          { time: to, price: Math.min(price, top) },
        ],
        style: { color: c, width: 1, lineStyle, fillBackground: true, backgroundColor: c, transparency: 85, text: label, textColor: c, horzLabelsAlign: "left", vertLabelsAlign: "top", fontSize: 11 },
      });
    } else if (it.kind === "note") {
      if (!label) return;
      // Its text runs right from where it sits; without a time, a day back, so it is on screen on the usual views.
      out.push({ id, kind: "text", text: label, points: [{ time: when(it.from) ?? t - DAY, price }], style: { color: PLAIN, width: 1, lineStyle: "solid", textColor: PLAIN, fontSize: 12 } });
    } else {
      const c = coach ? COACH : PLAIN;
      out.push({
        id,
        kind: "horizontal-line",
        points: [{ time: at, price }],
        style: { color: c, width: 1, lineStyle, textColor: c, showPriceLabels: true, text: label, horzLabelsAlign: "right", vertLabelsAlign: "top", fontSize: 11 },
      });
    }
  });
  return out;
}

/** Add them to the market's drawings; returns how many were added. The chart of that market, if open, takes them in. */
export function addChatDrawings(input: any): number {
  const coin = typeof input?.coin === "string" ? input.coin.trim() : "";
  if (!coin) return 0;
  const add = chatDrawings(input);
  if (!add.length) return 0;
  const market = chatMarket(coin);
  const key = scopedKey(`edgeline.drawings.v1.${market}`);
  try {
    let have: any[] = [];
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(v)) have = v;
    } catch {
      /* a broken entry is replaced */
    }
    localStorage.setItem(key, JSON.stringify([...have, ...add]));
  } catch {
    return 0;
  }
  window.dispatchEvent(new CustomEvent(DRAWINGS_EVENT, { detail: { market } }));
  return add.length;
}
