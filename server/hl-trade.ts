/**
 * Orders to Hyperliquid.
 *
 * The one place a signed action leaves for the venue's /exchange. What is sent is written in shared/hl-orders.ts
 * and signed in server/hl-sign.ts with the account's API (agent) wallet key, opened from its seal for the length
 * of the call. Reading the book back stays where it was (server/hyperliquid.ts): that needs no key.
 */
import { fetch as undiciFetch } from "undici";
import { egressFor } from "./egress";
import { hlInfo, ordersChanged } from "./hyperliquid";
import { hlAddressOf, signHlAction } from "./hl-sign";
import { splitHlAsset } from "@shared/hyperliquid";
import { metered } from "./meter";

const BASE = (process.env.HYPERLIQUID_BASE || "https://api.hyperliquid.xyz").replace(/\/+$/, "");
const MAINNET = !/testnet/i.test(BASE);

let lastNonce = 0;
/** The venue wants each signer's nonces to rise: the clock, nudged when two calls share a millisecond. */
const nonce = () => (lastNonce = Math.max(Date.now(), lastNonce + 1));

export class HlExchangeError extends Error {}
/** The request may have reached the venue and no usable answer came back: the venue may have acted on it. */
export class HlNoAnswerError extends HlExchangeError {}

/** Nothing was done with it: no connection, or too many requests. It says nothing of the order, which may be tried again. */
export class HlNotTakenError extends HlExchangeError {}

/** Failures that come before a connection is open: nothing was sent. Any other network error may have cut off an order already taken. */
const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * Sign and send one action. Returns the venue's `response` (its `data.statuses` for orders). Throws on a refusal.
 * `vault` is the sub-account it is for, left out for the account itself; past `expiresAfter` (ms) the venue refuses it.
 */
export async function hlExchange(agentKey: string, action: unknown, timeoutMs = 12_000, { vault = null, expiresAfter = null }: { vault?: string | null; expiresAfter?: number | null } = {}): Promise<any> {
  const n = nonce();
  const signature = await signHlAction(agentKey, action, n, MAINNET, vault, expiresAfter);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  ordersChanged();
  try {
    const res = metered("hl:exchange", await undiciFetch(`${BASE}/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ action, nonce: n, signature, vaultAddress: vault, ...(expiresAfter == null ? {} : { expiresAfter }) }),
      signal: ctl.signal,
      dispatcher: egressFor(BASE),
    } as any));
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON: said below */
    }
    // A gateway's 5xx, or an answer that cannot be read, says nothing about the order behind it.
    if (res.status >= 500 || (res.ok && json == null)) throw new HlNoAnswerError(`Hyperliquid gave no clear answer (HTTP ${res.status}): ${text.slice(0, 300)}`);
    if (res.status === 429) throw new HlNotTakenError("Hyperliquid answered HTTP 429: too many requests.");
    if (!res.ok) throw new HlExchangeError(`Hyperliquid answered HTTP ${res.status}: ${text.slice(0, 300)}`);
    if (json?.status !== "ok") throw new HlExchangeError(`Hyperliquid refused: ${typeof json?.response === "string" ? json.response : text.slice(0, 300)}`);
    return json.response;
  } catch (err: any) {
    if (ctl.signal.aborted || err?.name === "AbortError") throw new HlNoAnswerError(`Hyperliquid did not answer within ${Math.round(timeoutMs / 1000)} s.`);
    if (err instanceof HlExchangeError) throw err;
    const code = err?.cause?.code ?? err?.code;
    if (NEVER_SENT.has(code)) throw new HlNotTakenError(`Hyperliquid could not be reached (${code}): nothing was sent.`);
    throw new HlNoAnswerError(`The connection to Hyperliquid broke before it answered: ${err?.cause?.message ?? err?.message ?? err}`);
  } finally {
    ordersChanged();
    clearTimeout(timer);
  }
}

export interface HlMarket {
  coin: string;
  asset: number;
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated: boolean;
}

const markets = new Map<string, { at: number; list: HlMarket[] }>();
const HOUR = 3_600_000;

/** Every market of one book (the venue's own, or a builder's by name) with the number an order names it by. */
async function marketsOf(dex: string | null): Promise<HlMarket[]> {
  const key = dex ?? "";
  const have = markets.get(key);
  if (have && Date.now() - have.at < HOUR) return have.list;
  let base = 0;
  if (dex) {
    const dexs = (await hlInfo({ type: "perpDexs" })) as any[];
    const i = Array.isArray(dexs) ? dexs.findIndex((d) => d?.name === dex) : -1;
    if (i < 1) throw new HlExchangeError(`Hyperliquid lists no book called ${dex}.`);
    // A builder's markets are numbered from 100000 + 10000 for each book before it.
    base = 100_000 + i * 10_000;
  }
  const meta = (await hlInfo(dex ? { type: "meta", dex } : { type: "meta" })) as any;
  const list: HlMarket[] = (Array.isArray(meta?.universe) ? meta.universe : []).map((u: any, i: number) => ({
    coin: String(u.name),
    asset: base + i,
    szDecimals: Number(u.szDecimals),
    maxLeverage: Number(u.maxLeverage) || 1,
    onlyIsolated: u.onlyIsolated === true,
  }));
  markets.set(key, { at: Date.now(), list });
  return list;
}

/** A market by the venue's own name ("BTC", "xyz:GOLD"), case as the venue writes it. */
export async function hlMarket(coin: string): Promise<HlMarket> {
  const { dex } = splitHlAsset(coin);
  const list = await marketsOf(dex);
  const m = list.find((x) => x.coin === coin) ?? list.find((x) => x.coin.toUpperCase() === coin.toUpperCase());
  if (!m || !Number.isFinite(m.szDecimals)) throw new HlExchangeError(`Hyperliquid lists no market called ${coin}.`);
  return m;
}

/**
 * Whether `wallet` has approved the address this key signs as. A key the wallet does not know would be refused
 * on the first order with a message about a wallet that does not exist; asked here, it is refused on saving.
 */
export async function hlAgentApproved(wallet: string, agentKey: string): Promise<{ ok: boolean; address: string; validUntil: number | null }> {
  const address = hlAddressOf(agentKey);
  const agents = (await hlInfo({ type: "extraAgents", user: wallet })) as any[];
  const hit = Array.isArray(agents) ? agents.find((a) => String(a?.address ?? "").toLowerCase() === address.toLowerCase()) : null;
  return { ok: !!hit, address, validUntil: hit && Number.isFinite(Number(hit.validUntil)) ? Number(hit.validUntil) : null };
}
