/**
 * The tickers in the day's plan, with what the trader means to do with each: "looking to long HYPE and VVV,
 * short Bitcoin" reads as HYPE long, VVV long, BTC short. Plain words, no form: each sentence (or line, or
 * clause after ";") takes the intent its words name (long, short, or watch when none is said), and every
 * ticker in it shares that intent. A ticker is a coin's or market's name or symbol the journal knows, or
 * any word written in capitals.
 */
export type PlanIntent = "long" | "short" | "watch";
export interface PlanTicker {
  symbol: string;
  intent: PlanIntent;
}

/** Names people write for the markets they mean. */
const ALIAS: Record<string, string> = {
  bitcoin: "BTC", btc: "BTC", ethereum: "ETH", eth: "ETH", ether: "ETH", solana: "SOL", sol: "SOL",
  hype: "HYPE", hyperliquid: "HYPE", gold: "XAU", silver: "XAG", oil: "WTI", nasdaq: "NQ", spx: "SPX",
  sp500: "SPX", es: "ES", nq: "NQ", doge: "DOGE", dogecoin: "DOGE", xrp: "XRP", ripple: "XRP", zec: "ZEC", zcash: "ZEC",
};
/** Coins and markets common enough to know in lower case too. */
const COMMON = ["SUI", "AVAX", "LINK", "BNB", "ADA", "TON", "TRX", "DOT", "NEAR", "APT", "ARB", "OP", "INJ", "TIA", "SEI", "PEPE", "WIF", "BONK", "ENA", "ONDO", "JUP", "PUMP", "VVV", "TAO", "FET", "RENDER", "AAVE", "UNI", "LTC", "BCH", "XMR", "KAITO", "VIRTUAL", "FARTCOIN", "TRUMP", "NVDA", "TSLA", "AAPL", "MSTR", "COIN", "HOOD", "CRCL", "LIT", "U"];
/** Capitalised words that are not tickers. */
const NOT = new Set(["I", "A", "AM", "PM", "UTC", "CET", "CPI", "FOMC", "PPI", "NFP", "ATH", "ATL", "HTF", "LTF", "EMA", "SMA", "MA", "VWAP", "POC", "VAH", "VAL", "RR", "TP", "SL", "BE", "OK", "IF", "AND", "OR", "THE", "TO", "IN", "ON", "AT", "NO", "DCA", "OI", "CVD", "R", "USD", "USDT", "EU", "US"]);

const LONG = /\b(long|longs|longing|buy|buying|bid|bidding|bullish|accumulate|add|adding|scale in|get in)\b/i;
const SHORT = /\b(short|shorts|shorting|sell|selling|fade|fading|bearish|hedge)\b/i;

export function planTickers(text: string, known: ReadonlySet<string> = new Set()): PlanTicker[] {
  const common = new Set([...COMMON, ...Array.from(known, (k) => k.toUpperCase())]);
  const out: PlanTicker[] = [];
  const seen = new Map<string, number>();
  for (const clause of text.split(/[\n;.!?]+/)) {
    if (!clause.trim()) continue;
    const intent: PlanIntent = LONG.test(clause) && !SHORT.test(clause) ? "long" : SHORT.test(clause) && !LONG.test(clause) ? "short" : "watch";
    for (const m of Array.from(clause.matchAll(/\$?[A-Za-z][A-Za-z0-9]{0,9}/g))) {
      const word = m[0].replace(/^\$/, "");
      const lower = word.toLowerCase();
      let sym: string | null = ALIAS[lower] ?? null;
      if (!sym && word.length >= 2 && common.has(word.toUpperCase()) && !NOT.has(word.toUpperCase())) sym = word.toUpperCase();
      // A word in capitals (or with a $) is meant as a ticker even when the journal does not know it.
      if (!sym && (m[0].startsWith("$") || (word.length >= 2 && word === word.toUpperCase() && /[A-Z]/.test(word))) && !NOT.has(word)) sym = word.toUpperCase();
      if (!sym) continue;
      const at = seen.get(sym);
      // A later mention with an intent of its own wins over "watch".
      if (at != null) {
        if (intent !== "watch") out[at].intent = intent;
        continue;
      }
      seen.set(sym, out.length);
      out.push({ symbol: sym, intent });
    }
  }
  return out;
}
