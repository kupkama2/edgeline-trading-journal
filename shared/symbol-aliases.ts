/**
 * Names a market is known by besides its ticker: type "Anthropic" and get the ticker the venue lists it under.
 * Keys and values upper case, without spaces.
 */
export const SYMBOL_ALIASES: Record<string, string> = {
  ANTHROPIC: "ANT",
  GOOGLE: "GOOGL",
  ALPHABET: "GOOGL",
  APPLE: "AAPL",
  MICROSOFT: "MSFT",
  NVIDIA: "NVDA",
  TESLA: "TSLA",
  AMAZON: "AMZN",
  NETFLIX: "NFLX",
  FACEBOOK: "META",
  PALANTIR: "PLTR",
  ROBINHOOD: "HOOD",
  COINBASE: "COIN",
  MICROSTRATEGY: "MSTR",
  STRATEGY: "MSTR",
  CIRCLE: "CRCL",
  INTEL: "INTC",
  ORACLE: "ORCL",
  MICRON: "MU",
  SANDISK: "SNDK",
  SAMSUNG: "SMSN",
  BROADCOM: "AVGO",
  ALIBABA: "BABA",
  TSMC: "TSM",
  GAMESTOP: "GME",
  COREWEAVE: "CRWV",
  RIVIAN: "RIVN",
  SNOWFLAKE: "SNOW",
  ROBLOX: "RBLX",
  REDDIT: "RDDT",
  CLOUDFLARE: "NET",
  CROWDSTRIKE: "CRWD",
  WTI: "CL",
  OIL: "CL",
  BRENT: "BRENTOIL",
  GAS: "NATGAS",
  SPX: "SP500",
};

/** The ticker a typed name stands for, or the name itself. */
export const aliasOf = (typed: string): string => {
  const k = typed.trim().toUpperCase().replace(/\s+/g, "");
  return SYMBOL_ALIASES[k] ?? k;
};

/**
 * A typed name as one of Hyperliquid's markets: its exact name ("xyz:ANT", any case), else what it is an alias of,
 * else that ticker on the main book, else on a builder book with the xyz book first. Null when none lists it.
 */
export function resolveHlName(typed: string, names: readonly string[]): string | null {
  const q = typed.trim().toUpperCase();
  if (!q) return null;
  const exact = names.find((n) => n.toUpperCase() === q);
  if (exact) return exact;
  const t = aliasOf(q);
  const main = names.find((n) => !n.includes(":") && n.toUpperCase() === t);
  if (main) return main;
  const books = names
    .filter((n) => n.includes(":") && n.slice(n.indexOf(":") + 1).toUpperCase() === t)
    .sort((a, b) => Number(!a.startsWith("xyz:")) - Number(!b.startsWith("xyz:")));
  return books[0] ?? null;
}
