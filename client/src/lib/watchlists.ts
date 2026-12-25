/**
 * Watchlists, as TradingView has them: named lists of markets with sections, brought in from its text file and
 * written back to one. Kept per account and synced with the other chart settings; on the shared chart, kept in the
 * visitor's browser. The first list is what was pinned to the terminal before there were several.
 */
import { HL_TRADFI } from "@shared/call-sheet";
import { resolveHlName } from "@shared/symbol-aliases";
import { marketKey } from "@/lib/chart-recent";
import { kept } from "@/lib/kept";
import { scopedKey } from "@/lib/scoped-storage";
import { SHEET_FUTURES, sources, type Feed } from "@/lib/terminal";

/** A market by the name it is opened under, with TradingView's own when it came from there; or a section's heading. */
export type MarketRow = { s: string; tv?: string };
export type SectionRow = { h: string; shut?: boolean };
export type Row = MarketRow | SectionRow;
export type WatchList = { id: string; name: string; rows: Row[] };
export type Watchlists = { at: string; lists: WatchList[] };
/** Where a listed market is charted from, and under which name. */
export type ListMarket = { charted: string; feed: Feed };

export const MAX_ROWS = 1000;
export const isSection = (r: Row): r is SectionRow => "h" in r;
export const marketsOf = (l: WatchList): string[] => l.rows.flatMap((r) => (isSection(r) ? [] : [r.s]));

/* ---- a market's name ---- */

/** How a market is listed: a builder book's name as it is ("xyz:ANT"), any other by its bare name ("BTCUSDT" → "BTC"). */
export const pinOf = (symbol: string): string => (symbol.includes(":") ? symbol.replace(/^([A-Za-z0-9]+):(.*)$/, (_, d: string, n: string) => `${d.toLowerCase()}:${n.toUpperCase()}`) : marketKey(symbol));

/** What a listed name is charted from; null when nothing here charts it. `binance`: whether that symbol can be charted from Binance; asked first where Binance is what is traded. */
export function resolveMarket(s: string, hlNames: readonly string[], binance: (symbol: string) => boolean, binanceFirst: boolean): ListMarket | null {
  const own = s.endsWith("USDT") ? s : `${s}USDT`;
  const onBinance = !s.includes(":") && binance(own) ? ({ charted: own, feed: "binance" } as const) : null;
  if (onBinance && (binanceFirst || own === s)) return onBinance;
  // Hyperliquid quotes the smallest coins by the thousand as well, under a k.
  const hl = resolveHlName(HL_TRADFI[s] ?? s, hlNames) ?? resolveHlName(s.replace(/^1000(?=[A-Z])/, "k"), hlNames);
  if (hl) return { charted: hl, feed: "hyperliquid" };
  if (sources.futures && SHEET_FUTURES.includes(s)) return { charted: s, feed: "sheet" };
  return onBinance;
}

/* ---- TradingView's names ---- */

/** Its futures by their root, and the index and metal names its brokers use, as the markets charted here. */
const ROOTS: Record<string, string> = { ES: "ES", MES: "ES", NQ: "NQ", MNQ: "NQ", YM: "YM", MYM: "YM", GC: "XAU", MGC: "XAU", SI: "XAG", SIL: "XAG", CL: "WTI", MCL: "WTI", BTC: "BTC", MBT: "BTC", ETH: "ETH", MET: "ETH", HG: "xyz:COPPER", NG: "xyz:NATGAS" };
const NAMES: Record<string, string> = { XAUUSD: "XAU", GOLD: "XAU", XAGUSD: "XAG", SILVER: "XAG", XCUUSD: "xyz:COPPER", USOIL: "WTI", WTICOUSD: "WTI", UKOIL: "xyz:BRENTOIL", BCOUSD: "xyz:BRENTOIL", US500: "SPX", SPX500: "SPX", SPX500USD: "SPX", SPX: "SPX", US100: "US100", NAS100: "US100", NAS100USD: "US100", NDX: "US100", DXY: "DXY" };
const FIAT = "USD|EUR|GBP|JPY|CHF|AUD|NZD|CAD|CZK|PLN|SEK|NOK|HKD|SGD|CNH|MXN|ZAR|TRY";
const PAIR = new RegExp(`^(${FIAT})(${FIAT})$`);
const FUTURES_VENUE = /^(CME|CBOT|COMEX|NYMEX)/;
const STOCK_VENUE = /^(NASDAQ|NYSE|AMEX|ARCA|BATS|CBOE|OTC|TSX|LSE|XETR|EURONEXT|SIX|MIL|HKEX|TSE)$/;

/** "BINANCE:BTCUSDT.P" → "BTC", "NASDAQ:NVDA" → "xyz:NVDA", "CME_MINI:ES1!" → "ES". What is not charted here keeps a name that opens nothing, never another market's. */
export function fromTradingView(tv: string): string {
  const [, venue = "", raw] = /^(?:([^:]*):)?(.*)$/.exec(tv.trim().toUpperCase())!;
  const sym = raw.replace(/(\.PS?|_P)$/, "");
  const named = (k: string) => HL_TRADFI[k] ?? k;
  if (FUTURES_VENUE.test(venue) || /\d!$/.test(sym)) {
    const root = /^([A-Z0-9]+?)(?:\d!|[FGHJKMNQUVXZ](?:\d{4}|\d{1,2}))$/.exec(sym)?.[1];
    return root && ROOTS[root] ? named(ROOTS[root]) : sym;
  }
  if (NAMES[sym]) return named(NAMES[sym]);
  if (PAIR.test(sym)) return named(sym);
  if (STOCK_VENUE.test(venue)) return `xyz:${sym}`;
  const coin = /^([A-Z0-9]+?)(?:(?:USDT|USDC|USD)PERP|PERP|USDT|USDC|FDUSD|BUSD|USD)$/.exec(sym)?.[1];
  // A coin that shares a stock's or an index's ticker stays the coin.
  if (coin) return HL_TRADFI[coin] && !["XAU", "XAG"].includes(coin) ? `${coin}USDT` : named(coin);
  return venue && venue !== "HYPERLIQUID" ? `xyz:${sym}` : sym;
}

/** The reverse, for a market that was added here: a name TradingView knows. */
const ON_TV: Record<string, string> = { ES: "CME_MINI:ES1!", NQ: "CME_MINI:NQ1!", YM: "CBOT_MINI:YM1!", "XYZ:GOLD": "OANDA:XAUUSD", "XYZ:SILVER": "OANDA:XAGUSD", "XYZ:COPPER": "OANDA:XCUUSD", "XYZ:CL": "NYMEX:CL1!", "XYZ:BRENTOIL": "TVC:UKOIL", "XYZ:NATGAS": "NYMEX:NG1!", "XYZ:SP500": "SP:SPX", "XYZ:XYZ100": "NASDAQ:NDX", "XYZ:DXY": "TVC:DXY", "XYZ:EUR": "FX:EURUSD", "XYZ:JPY": "FX:USDJPY", "XYZ:GBP": "FX:GBPUSD" };
export function toTradingView(row: MarketRow, market: ListMarket | null, onBinance: (symbol: string) => boolean): string {
  if (row.tv) return row.tv;
  const name = market?.charted ?? row.s;
  const fixed = ON_TV[name.toUpperCase()];
  if (fixed) return fixed;
  // A stock's exchange is not known here; TradingView finds a bare ticker by itself.
  if (name.includes(":")) return name.slice(name.indexOf(":") + 1);
  if (market?.feed === "binance") return `BINANCE:${name}.P`;
  const base = /^k[A-Z]/.test(name) ? `1000${name.slice(1)}` : name;
  return onBinance(`${base}USDT`) ? `BINANCE:${base}USDT.P` : `HYPERLIQUID:${name.toUpperCase()}USDC.P`;
}

/* ---- the text file ---- */

/** Its text: names apart by commas or lines, a section as "###NAME". The same market twice is taken once. */
export function parseList(text: string): Row[] {
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const part of text.replace(/^\uFEFF/, "").split(/[,;\r\n\t]+/)) {
    const t = part.replace(/\p{Cf}/gu, "").trim();
    if (rows.length >= MAX_ROWS) break;
    if (t.startsWith("###")) {
      const h = t.slice(3).trim().slice(0, 60);
      if (h) rows.push({ h });
    } else if (/^[A-Za-z0-9_]*:?[A-Za-z0-9][A-Za-z0-9._!&-]{0,60}$/.test(t)) {
      const s = fromTradingView(t);
      if (seen.has(s)) continue;
      seen.add(s);
      rows.push({ s, tv: t.toUpperCase() });
    }
  }
  return rows;
}
export const writeList = (l: WatchList, name: (r: MarketRow) => string): string => l.rows.map((r) => (isSection(r) ? `###${r.h.replace(/[,;\r\n\t]+/g, " ")}` : name(r))).join(",");

/* ---- changes ---- */

/** The rows with one more at the end; unchanged when it is there already. */
export function addMarket(rows: Row[], row: MarketRow): Row[] {
  return rows.some((r) => !isSection(r) && r.s === row.s) ? rows : [...rows, row].slice(0, MAX_ROWS);
}
export const listed = (rows: readonly Row[], symbol: string | null): boolean => !!symbol && rows.some((r) => !isSection(r) && marketKey(r.s) === marketKey(symbol));
export const toggleMarket = (rows: Row[], symbol: string): Row[] => (listed(rows, symbol) ? rows.filter((r) => isSection(r) || marketKey(r.s) !== marketKey(symbol)) : addMarket(rows, { s: pinOf(symbol) }));

/** Where the section holding `i` starts and ends (the rows above the first heading are one too). */
function sectionAt(rows: readonly Row[], i: number): [number, number] {
  let a = i;
  while (a > 0 && !isSection(rows[a])) a--;
  let b = i + 1;
  while (b < rows.length && !isSection(rows[b])) b++;
  return [a, b];
}
/** A row put where another stands. A heading takes its section along, and lands around a whole section, never inside one. */
export function moveRow(rows: Row[], from: number, to: number): Row[] {
  if (from === to || !rows[from] || !rows[to]) return rows;
  const [a, b] = isSection(rows[from]) ? sectionAt(rows, from) : [from, from + 1];
  if (to >= a && to < b) return rows;
  let at = from < to ? to + 1 : to;
  if (isSection(rows[from])) at = sectionAt(rows, to)[from < to ? 1 : 0];
  const block = rows.slice(a, b);
  const rest = [...rows.slice(0, a), ...rows.slice(b)];
  rest.splice(at > a ? at - block.length : at, 0, ...block);
  return rest;
}

/** The markets in the order they are on screen: not those under a folded heading, and as last sorted while that still names the same ones. */
export function onScreen(rows: Row[], sorted: string[] | null): string[] {
  const names: string[] = [];
  let shut = false;
  for (const r of rows) {
    if (isSection(r)) shut = !!r.shut;
    else if (!shut) names.push(r.s);
  }
  return sorted?.length === names.length && names.every((n) => sorted.includes(n)) ? sorted : names;
}
/** The next market in the loop from the one at `at`: forward or back, wrapping; the first when it is none of them. */
export const stepFrom = (at: number, count: number, step: 1 | -1): number => (at < 0 ? (step === 1 ? 0 : count - 1) : (at + step + count) % count);

/* ---- kept ---- */

const newId = () => Math.random().toString(36).slice(2, 10);
export const DEFAULT_MARKETS = { terminal: ["xyz:ANT", "BTC"], shared: ["BTC", "ETH", "SOL", "HYPE", "xyz:SP500", "xyz:XYZ100", "xyz:GOLD"] };

/** The kept lists, only what is whole. Nothing kept: one list, of what was pinned before. */
export function readLists(raw: string | null, pins: string | null): Watchlists {
  const parse = (x: string | null): any => {
    try {
      return JSON.parse(x ?? "null");
    } catch {
      return null;
    }
  };
  const v = parse(raw);
  const lists: WatchList[] = (Array.isArray(v?.lists) ? v.lists : [])
    .filter((l: any) => l && typeof l.id === "string" && typeof l.name === "string" && Array.isArray(l.rows))
    .map((l: any) => ({ id: l.id, name: l.name, rows: l.rows.filter((r: any) => r && (typeof r.s === "string" || typeof r.h === "string")) }));
  if (lists.length) return { at: lists.some((l) => l.id === v.at) ? v.at : lists[0].id, lists };
  const old = parse(pins);
  const names: string[] = Array.isArray(old) ? old.filter((s: unknown) => typeof s === "string") : sources.futures ? DEFAULT_MARKETS.terminal : DEFAULT_MARKETS.shared;
  return { at: "first", lists: [{ id: "first", name: "Watchlist", rows: names.map((s) => ({ s })) }] };
}

const store = kept<Watchlists>("edgeline.terminal.watchlists.v1", (raw) => {
  let pins: string | null = null;
  try {
    pins = localStorage.getItem(scopedKey("edgeline.terminal.pins.v1"));
  } catch {
    /* none */
  }
  return readLists(raw, pins);
});
export const useWatchlists = store.use;
export const currentList = (w: Watchlists): WatchList => w.lists.find((l) => l.id === w.at) ?? w.lists[0];
export const restoreLists = (w: Watchlists): void => store.set(w);
export const openList = (id: string): void => store.set({ ...store.read(), at: id });
/** Changes the open list. */
export function changeList(change: (l: WatchList) => Partial<WatchList>): void {
  const w = store.read();
  const now = currentList(w);
  store.set({ ...w, lists: w.lists.map((l) => (l === now ? { ...l, ...change(l) } : l)) });
}
export const changeRows = (change: (rows: Row[]) => Row[]): void => changeList((l) => ({ rows: change(l.rows) }));
/** A new list, opened. */
export function createList(name: string, rows: Row[] = []): void {
  const w = store.read();
  const id = newId();
  store.set({ at: id, lists: [...w.lists, { id, name: name.slice(0, 60), rows }] });
}
/** Takes the open list away; the last one leaves an empty list behind. */
export function deleteList(): void {
  const w = store.read();
  const now = currentList(w);
  const rest = w.lists.filter((l) => l !== now);
  const lists = rest.length ? rest : [{ id: newId(), name: "Watchlist", rows: [] }];
  store.set({ at: lists[Math.max(0, w.lists.indexOf(now) - 1)].id, lists });
}
