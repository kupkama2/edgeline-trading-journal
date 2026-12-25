/**
 * The shared chart's own answers to what a chart asks for. That page has no account and asks this site's server for
 * nothing: its markets and bars come straight from Hyperliquid's and Binance's public addresses into the visitor's
 * browser, in the shape the server gives them, so the chart is the very same component. Anything else a chart
 * component might ask for is answered "not here", never sent.
 */
import { BASE_TFS, tfMs } from "@/lib/timeframes";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Bar = { t: number; o: number; h: number; l: number; c: number; v: number; tb?: number };
const env = (import.meta as any).env ?? {};
const HL = env.VITE_HYPERLIQUID_HTTP ?? "https://api.hyperliquid.xyz";
const BINANCE = env.VITE_BINANCE_FUTURES_HTTP ?? "https://fapi.binance.com";
const PAGE = 1000;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function publicMarket(fetchImpl: Fetch = (u, i) => fetch(u, i), now: () => number = Date.now) {
  async function get(url: string, init?: RequestInit): Promise<any> {
    // No cookie and no address of ours goes along.
    const res = await fetchImpl(url, { ...init, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(res.status === 429 ? "The exchange asks for a pause." : `${new URL(url).host}: ${res.status}`);
    return res.json();
  }
  const info = (body: unknown) => get(`${HL}/info`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const live = (m: any): string[] => (m?.universe ?? []).filter((a: any) => a?.name && !a.isDelisted).map((a: any) => String(a.name));
  /** Hyperliquid's own perps, then every builder book's ("xyz:GOLD"). A book that does not answer is left out. */
  async function hlSymbols(): Promise<string[]> {
    const [main, dexs] = await Promise.all([info({ type: "meta" }), info({ type: "perpDexs" }).catch(() => [])]);
    const books = (Array.isArray(dexs) ? dexs : []).map((d: any) => d?.name).filter((n: any): n is string => typeof n === "string" && !!n);
    const rest = await Promise.all(books.map((dex) => info({ type: "meta", dex }).then((m) => live(m).map((n) => (n.includes(":") ? n : `${dex}:${n}`)), () => [] as string[])));
    return [...live(main), ...rest.flat()];
  }
  /** Binance's USDT perps, by their base coin. */
  async function binanceSymbols(): Promise<string[]> {
    const rows = await get(`${BINANCE}/fapi/v1/ticker/price`);
    return (Array.isArray(rows) ? rows : []).map((r: any) => String(r?.symbol ?? "")).filter((s) => /^[A-Z0-9]+USDT$/.test(s));
  }

  /** Up to a thousand bars ending before `before` (now when left out), oldest first. */
  async function candles(venue: string, symbol: string, interval: string, before: number | null): Promise<Bar[]> {
    const end = before ?? now();
    if (venue === "hyperliquid") {
      const rows = await info({ type: "candleSnapshot", req: { coin: symbol, interval, startTime: Math.floor(end - PAGE * tfMs(interval)!), endTime: Math.floor(before == null ? end : end - 1) } });
      return (Array.isArray(rows) ? rows : []).map((k: any) => ({ t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v })).filter((k) => before == null || k.t < before);
    }
    const rows = await get(`${BINANCE}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${PAGE}${before == null ? "" : `&endTime=${Math.floor(before) - 1}`}`);
    return (Array.isArray(rows) ? rows : []).map((k: any) => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], tb: +k[9] }));
  }

  /** What stands in for the network on that page (setTransport in lib/queryClient). */
  async function transport(url: string, init?: RequestInit): Promise<Response> {
    const u = new URL(url, "http://chart.invalid");
    const q = u.searchParams;
    const read = (init?.method ?? "GET").toUpperCase() === "GET";
    try {
      if (read && u.pathname === "/api/terminal/hl-symbols") return json(await hlSymbols());
      if (read && u.pathname === "/api/terminal/candles") {
        const [symbol, interval, venue] = [q.get("symbol") ?? "", q.get("interval") ?? "", q.get("venue") ?? "binance"];
        if (!symbol || !(BASE_TFS as readonly string[]).includes(interval) || (venue !== "binance" && venue !== "hyperliquid")) return json({ message: "No candles." }, 404);
        return json({ pair: symbol, interval, candles: await candles(venue, symbol, interval, Number(q.get("before")) || null) });
      }
    } catch (e) {
      return json({ message: e instanceof Error ? e.message : "The exchange did not answer." }, 502);
    }
    return json({ message: "Not on this page." }, 404);
  }
  return { transport, binanceSymbols };
}
