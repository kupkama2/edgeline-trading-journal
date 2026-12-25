/** Propr's trading API, as far as the pilot uses it. The key is read from the environment and never logged. */
import type { LiveOrder, PxFill, PxOrder, PxPosition } from "@shared/propr-live";
import { metered } from "./meter";

/** Propr answered no: the request did nothing. */
export class ProprRefused extends Error {}
/** No clear answer: it may have been carried out. */
export class ProprNoAnswer extends Error {}

const BASE = () => (process.env.PROPR_BASE || "https://api.propr.xyz/v1").replace(/\/+$/, "");
export const proprKey = (): string => process.env.PROPR_API_KEY?.trim() || "";

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = metered("propr", await fetch(`${BASE()}${path}`, {
      method,
      headers: { "X-API-Key": proprKey(), accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    }));
    text = await res.text();
  } catch (err) {
    throw new ProprNoAnswer(`Propr did not answer (${String((err as Error)?.name ?? "error")})`);
  }
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* said below */
  }
  // Too many requests, a server's own fault, or an answer that cannot be read say nothing about the order behind them.
  if (res.status === 429 || res.status >= 500 || (res.ok && json == null)) throw new ProprNoAnswer(`Propr answered HTTP ${res.status}`);
  if (!res.ok) throw new ProprRefused(`${json?.code ? `${json.code} ` : ""}${String(json?.message ?? `HTTP ${res.status}`)}`.slice(0, 200));
  return json as T;
}

/** Every row of a list, page by page until one brings nothing new (the page size is the server's to cap). */
async function all<T>(path: string, params: Record<string, string>, idOf: (x: T) => string): Promise<T[]> {
  const got = new Map<string, T>();
  for (let page = 0; page < 40; page++) {
    const q = new URLSearchParams({ ...params, limit: "100", offset: String(got.size) });
    const { data } = await call<{ data?: T[] }>("GET", `${path}?${q}`);
    if (!Array.isArray(data)) throw new ProprNoAnswer("Propr sent a list that cannot be read");
    const before = got.size;
    for (const x of data) got.set(idOf(x), x);
    if (got.size === before) return Array.from(got.values());
  }
  throw new ProprNoAnswer("Propr's list does not end");
}

const at = (account: string) => `/accounts/${encodeURIComponent(account)}`;
export const propr = {
  /** The accounts of the running challenges. */
  async accounts(): Promise<string[]> {
    const { data } = await call<{ data?: { accountId?: string; status?: string }[] }>("GET", "/challenge-attempts?status=active");
    if (!Array.isArray(data)) throw new ProprNoAnswer("Propr sent a list that cannot be read");
    return Array.from(new Set(data.filter((x) => x.accountId && (x.status ?? "active") === "active").map((x) => String(x.accountId))));
  },
  orders: (account: string, coin?: string) => all<PxOrder>(`${at(account)}/orders`, coin ? { base: coin } : {}, (o) => o.orderId),
  positions: async (account: string) => (await all<PxPosition>(`${at(account)}/positions`, { status: "open" }, (p) => p.positionId)).filter((p) => Number(p.quantity) > 0),
  fills: (account: string) => all<PxFill>(`${at(account)}/trades`, {}, (t) => t.tradeId),
  /** The leverage set on a coin, or null when Propr does not list it. */
  async leverage(account: string, coin: string): Promise<number | null> {
    try {
      const r = await call<{ leverage?: string; data?: { leverage?: string } }>("GET", `${at(account)}/margin-config/${encodeURIComponent(coin)}`);
      return Math.max(1, Number(r.leverage ?? r.data?.leverage) || 1);
    } catch (err) {
      if (err instanceof ProprRefused) return null;
      throw err;
    }
  },
  send: (account: string, orders: LiveOrder[], orderGroupId?: string) => call<{ data?: PxOrder[] }>("POST", `${at(account)}/orders`, orderGroupId ? { orderGroupId, orders } : { orders }),
  /** False when there was nothing left to cancel. */
  async cancel(account: string, orderId: string): Promise<boolean> {
    try {
      await call("POST", `${at(account)}/orders/${encodeURIComponent(orderId)}/cancel`, {});
      return true;
    } catch (err) {
      if (err instanceof ProprRefused) return false;
      throw err;
    }
  },
};
