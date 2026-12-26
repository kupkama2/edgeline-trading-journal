/** Propr's trading API, as far as the pilot uses it. The key is the one saved on the pilot page, or the environment's; it is never logged. */
import { isLive, type LiveOrder, type PxFill, type PxOrder, type PxPosition } from "@shared/propr-live";
import { opens } from "@shared/propr-desk";
import { sql } from "./db";
import { metered } from "./meter";
import { open, seal } from "./secrets";

/** Propr answered no: the request did nothing. */
export class ProprRefused extends Error {}
/** No clear answer: it may have been carried out. `slow` when Propr asked for fewer requests, `endless` when a list had more pages than are walked. */
export class ProprNoAnswer extends Error {
  slow?: boolean;
  endless?: boolean;
}

const BASE = () => (process.env.PROPR_BASE || "https://api.propr.xyz/v1").replace(/\/+$/, "");
let saved: string | null | undefined;
/** The key in use, "" for none. The saved one is read from the database once. */
export async function proprKey(): Promise<string> {
  if (saved === undefined) {
    const [row] = await sql<{ sealed: string }[]>`SELECT sealed FROM server_secrets WHERE name = 'propr'`;
    saved = open(row?.sealed);
  }
  return saved || process.env.PROPR_API_KEY?.trim() || "";
}
export async function saveProprKey(key: string): Promise<void> {
  const at = new Date().toISOString();
  await sql`INSERT INTO server_secrets (name, sealed, updated_at) VALUES ('propr', ${seal(key)}, ${at})
    ON CONFLICT (name) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = EXCLUDED.updated_at`;
  saved = key;
}

let writes = 0;
/** How many orders have been sent or cancelled: a list read before one of them may be out of date. */
export const proprWrites = (): number => writes;
/** A read that got no answer quickly (a cut line, a server's own fault) is asked once more: reading twice changes nothing. Not one that timed out, nor one told to slow down. */
const AGAIN_WITHIN_MS = 3_000;
async function call<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown, key?: string): Promise<T> {
  key ??= await proprKey();
  if (method !== "GET") {
    // An order sent or cancelled. Setting the leverage changes no list.
    if (method === "POST") writes++;
    return once<T>(method, path, body, key);
  }
  const began = Date.now();
  try {
    return await once<T>(method, path, body, key);
  } catch (err) {
    if (!(err instanceof ProprNoAnswer) || err.slow || Date.now() - began > AGAIN_WITHIN_MS) throw err;
    return once<T>(method, path, body, key);
  }
}
async function once<T>(method: "GET" | "POST" | "PUT", path: string, body: unknown, key: string): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = metered("propr", await fetch(`${BASE()}${path}`, {
      method,
      headers: { "X-API-Key": key, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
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
  if (res.status === 429 || res.status >= 500 || (res.ok && json == null)) throw Object.assign(new ProprNoAnswer(`Propr answered HTTP ${res.status}`), { slow: res.status === 429 });
  if (!res.ok) throw new ProprRefused(`${json?.code ? `${json.code} ` : ""}${String(json?.message ?? `HTTP ${res.status}`)}`.slice(0, 200));
  return json as T;
}

/** Every row of a list, page by page until one brings nothing new (the page size is the server's to cap). */
async function all<T>(path: string, params: Record<string, string>, idOf: (x: T) => string): Promise<T[]> {
  const got = new Map<string, T>();
  // The account's fills are all needed for its result, and while they cannot be read no trade is managed: a long walk
  // is better than none, though a pass takes as long as it does.
  for (let page = 0; page < 400; page++) {
    const q = new URLSearchParams({ ...params, limit: "100", offset: String(got.size) });
    const { data } = await call<{ data?: T[] }>("GET", `${path}?${q}`);
    if (!Array.isArray(data)) throw new ProprNoAnswer("Propr sent a list that cannot be read");
    const before = got.size;
    for (const x of data) got.set(idOf(x), x);
    if (got.size === before) return Array.from(got.values());
  }
  throw Object.assign(new ProprNoAnswer("Propr's list does not end"), { endless: true });
}

interface MarginConfig {
  configId?: string;
  marginMode?: string;
  leverage?: string | number;
}
interface Phase {
  phaseId?: string;
  attemptPhaseId?: string;
  order?: number;
  status?: string;
  startingBalance?: string;
}
interface Attempt {
  attemptId?: string;
  accountId?: string;
  status?: string;
  currentPhaseId?: string | null;
  currentPhase?: Phase;
  phases?: Phase[];
}
export interface ProprAccount {
  id: string;
  size: number | null;
  attemptId?: string;
}
const startOf = (x: Attempt): number | null => {
  // The phase it is in, by either of its ids; an attempt not traded yet may name none and have none active: its first then.
  const phases = [...(x.phases ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const tried = [x.currentPhase, phases.find((p) => x.currentPhaseId && (p.phaseId === x.currentPhaseId || p.attemptPhaseId === x.currentPhaseId)), phases.find((p) => p.status === "active"), ...phases];
  for (const p of tried) {
    const n = Number(p?.startingBalance);
    if (n > 0) return n;
  }
  return null;
};

const fieldsOf = (x: unknown, at = "", depth = 0): string =>
  x && typeof x === "object" && depth < 4
    ? Object.entries(Array.isArray(x) ? { "0": x[0] } : x).map(([k, v]) => fieldsOf(v, at ? `${at}.${k}` : k, depth + 1)).join(" ").slice(0, 1500)
    : at;

/** Rows under the market's whole name: Propr may give "xyz:GOLD" as the asset and the short name as the base. */
const named = <T extends { base: string; asset?: string }>(rows: T[]): T[] => rows.map((x) => (x.asset?.includes(":") ? { ...x, base: x.asset } : x));

/**
 * Stops and targets Propr was asked to cancel and did not refuse, and when. Its list may still show one as open for a moment: taken for a
 * stop that is there, the real one would be cleared as the spare. After that the list is believed again: sooner than the owner's own cancel gives up on an answer (18 s), so one that stayed can be pressed again.
 */
const pulled = new Map<string, number>();
const PULLED_MS = 15_000;
/** For how long one of them is still not counted on as a stop that is there, should its list be later than that. */
const LEAVING_MS = 3 * 60_000;
const pull = (orderId: string): void => {
  for (const [id, when] of Array.from(pulled)) if (Date.now() - when >= LEAVING_MS) pulled.delete(id);
  pulled.set(orderId, Date.now());
};
const unpulled = (o: PxOrder): PxOrder => {
  const when = pulled.get(o.orderId);
  return when != null && Date.now() - when < PULLED_MS && isLive(o) && Number(o.triggerPrice) > 0 && !opens(o) ? { ...o, status: "cancelled" } : o;
};

const at = (account: string) => `/accounts/${encodeURIComponent(account)}`;
export const propr = {
  /** The accounts of the running challenges, each with the balance it started on (null when Propr does not say). */
  async accounts(key?: string): Promise<ProprAccount[]> {
    const { data } = await call<{ data?: Attempt[] }>("GET", "/challenge-attempts?status=active", undefined, key);
    if (!Array.isArray(data)) throw new ProprNoAnswer("Propr sent a list that cannot be read");
    const out = new Map<string, ProprAccount>();
    for (const x of data) if (x.accountId && (x.status ?? "active") === "active") out.set(x.accountId, { id: x.accountId, size: startOf(x), attemptId: x.attemptId });
    return Array.from(out.values());
  },
  /** The same balance from the attempt's own page, for when the list leaves its phases out. */
  async size(a: ProprAccount): Promise<number | null> {
    if (a.size != null || !a.attemptId) return a.size;
    const r = await call<Attempt & { data?: Attempt }>("GET", `/challenge-attempts/${encodeURIComponent(a.attemptId)}`);
    const got = r.data ?? r;
    const n = startOf(got);
    // What it does say, by name alone, to read it right next time.
    if (n == null) console.error(`[propr] no starting balance in: ${fieldsOf(got)}`);
    return n;
  },
  /** A coin's orders, or all. For a market beside crypto the whole list is read: which name its filter goes by is not documented. `raw` is the list as Propr gives it, for whoever asks what became of a cancel. */
  async orders(account: string, coin?: string, raw = false): Promise<PxOrder[]> {
    const plain = coin && !coin.includes(":");
    const list = named(await all<PxOrder>(`${at(account)}/orders`, plain ? { base: coin } : {}, (o) => o.orderId));
    const rows = raw ? list : list.map(unpulled);
    return coin && !plain ? rows.filter((o) => o.base === coin) : rows;
  },
  /** A raw list, with what was just cancelled read as such. */
  believed: (rows: PxOrder[]): PxOrder[] => rows.map(unpulled),
  positions: async (account: string) => named(await all<PxPosition>(`${at(account)}/positions`, { status: "open" }, (p) => p.positionId)).filter((p) => Number(p.quantity) > 0),
  fills: (account: string) => all<PxFill>(`${at(account)}/trades`, {}, (t) => t.tradeId),
  /** The leverage on a coin, raised to `want` when it is under it and Propr lets it be; null when Propr does not list the coin. */
  async leverage(account: string, coin: string, want: number): Promise<number | null> {
    try {
      const got = await call<MarginConfig & { data?: MarginConfig }>("GET", `${at(account)}/margin-config/${encodeURIComponent(coin)}`);
      const r = got.data ?? got;
      const is = Math.max(1, Number(r.leverage) || 1);
      if (is >= want || !r.configId) return is;
      try {
        await call("PUT", `${at(account)}/margin-config/${encodeURIComponent(r.configId)}`, { exchange: "hyperliquid", asset: coin, marginMode: r.marginMode ?? "cross", leverage: want });
        return want;
      } catch (err) {
        // Not allowed, or no clear answer: the lower one is the safe one to count with.
        if (err instanceof ProprRefused || err instanceof ProprNoAnswer) return is;
        throw err;
      }
    } catch (err) {
      if (err instanceof ProprRefused) return null;
      throw err;
    }
  },
  send: (account: string, orders: LiveOrder[], orderGroupId?: string) => call<{ data?: PxOrder[] }>("POST", `${at(account)}/orders`, orderGroupId ? { orderGroupId, orders } : { orders }),
  /** The stops and targets cancelled in the last few minutes. One of them still in the list as open may be gone: it is no reason to clear another. */
  leaving: (): Set<string> => new Set(Array.from(pulled).filter(([, when]) => Date.now() - when < LEAVING_MS).map(([id]) => id)),
  /** False when there was nothing left to cancel. */
  async cancel(account: string, orderId: string): Promise<boolean> {
    try {
      await call("POST", `${at(account)}/orders/${encodeURIComponent(orderId)}/cancel`, {});
      pull(orderId);
      return true;
    } catch (err) {
      if (err instanceof ProprRefused) return false;
      // Its answer lost, it may well have been carried out. Wrong, it costs a spare stop for a moment.
      if (err instanceof ProprNoAnswer && !err.slow) pull(orderId);
      throw err;
    }
  },
};
