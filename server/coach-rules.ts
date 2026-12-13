/**
 * The coaches' rule cards, for the chat's setup review: kept in the database (meta/coachCards), never in the
 * code, because the repository is public. Pushed like the rest of the call sheet's meta:
 * { generated, cards: [{ id, name, community?, style?, markets, timeframes, body }] }.
 */

export interface CoachCard {
  id: string;
  name: string;
  community?: string;
  style?: string;
  markets: string[] | string;
  timeframes: string[] | string;
  body: string;
}

export async function coachCards(): Promise<{ generated: string | null; cards: CoachCard[] }> {
  // Loaded here, not at the top: picking cards for a market (below) needs no database.
  const { callSheetStore } = await import("./storage");
  const doc = await callSheetStore.get("meta", "coachCards");
  if (!doc) return { generated: null, cards: [] };
  try {
    const v = JSON.parse(doc.body) as { generated?: string; cards?: CoachCard[] };
    const cards = (v.cards ?? []).filter((c) => c && typeof c.id === "string" && typeof c.body === "string");
    return { generated: v.generated ?? null, cards };
  } catch {
    return { generated: null, cards: [] };
  }
}

const list = (v: string[] | string) => (Array.isArray(v) ? v : [v]).map((x) => String(x).toLowerCase());

/** The cards that speak to a market: its own name, its class (alts, indices, gold...), or every market. */
export function cardsFor(cards: CoachCard[], market?: string | null): CoachCard[] {
  if (!market) return cards;
  const raw = market.toUpperCase().replace(/^.*:/, "");
  const FX = ["EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF", "USD"];
  const fx = /^[A-Z]{6}$/.test(raw) && FX.includes(raw.slice(0, 3)) && FX.includes(raw.slice(3));
  const m = fx ? raw : raw.replace(/(USDT|USDC|USD)$/, "");
  const index = ["ES", "NQ", "SPX", "NDX", "YM", "RTY"].includes(m);
  const metal = ["XAU", "GOLD", "XAG", "SILVER"].includes(m);
  const crypto = !index && !metal && !fx;
  return cards.filter((c) => {
    const ms = list(c.markets);
    if (!ms.length || ms.some((x) => x === "all" || x === "any" || x.includes("everything"))) return true;
    return ms.some(
      (x) =>
        x === m.toLowerCase() ||
        (crypto && (x.includes("alt") || x.includes("crypto") || (m === "BTC" && x.includes("btc")) || (m === "ETH" && x.includes("eth")))) ||
        (index && (x.includes("index") || x.includes("indices") || x === "es" || x === "nq" || x === "spx" || x.includes("futures"))) ||
        (metal && (x.includes("gold") || x.includes("metal") || x.includes("xau"))) ||
        (fx && (x.includes("fx") || x.includes("forex"))),
    );
  });
}
