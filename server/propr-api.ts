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
    // Always one row, with nothing in it when no key is saved: no row at all is a question that never ran, as when the
    // connections drop, and is not kept as "no key" until the next restart.
    const [row] = await sql<{ sealed: string | null }[]>`SELECT (SELECT sealed FROM server_secrets WHERE name = 'propr') AS sealed`;
    if (!row) throw new Error("the Propr key could not be read");
    saved = open(row.sealed);
  }
  return saved || process.env.PROPR_API_KEY?.trim() || "";
}
export async function saveProprKey(key: string): Promise<void> {
  const at = new Date().toISOString();
  const [row] = await sql`INSERT INTO server_secrets (name, sealed, updated_at) VALUES ('propr', ${seal(key)}, ${at})
    ON CONFLICT (name) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = EXCLUDED.updated_at RETURNING name`;
  if (!row) throw new Error("the Propr key was not saved");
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
  if (res.status === 429) slowDown();
  // Too many requests, a server's own fault, or an answer that cannot be read say nothing about the order behind them.
  if (res.status === 429 || res.status >= 500 || (res.ok && json == null)) throw Object.assign(new ProprNoAnswer(`Propr answered HTTP ${res.status}`), { slow: res.status === 429 });
  if (!res.ok) throw new ProprRefused(`${json?.code ? `${json.code} ` : ""}${String(json?.message ?? `HTTP ${res.status}`)}`.slice(0, 200));
  return json as T;
}

/** How many pages are asked for at a time, of all lists together: a pass reads three of them at once. */
const SIDE_BY_SIDE = 8;
let out = 0;
const queued: (() => void)[] = [];
/** `fn` once fewer than that many are out, in the order they came. */
async function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  // Whoever is done hands its place on, so nobody takes it in between.
  if (out < SIDE_BY_SIDE) out++;
  else await new Promise<void>((go) => queued.push(go));
  try {
    return await fn();
  } finally {
    const next = queued.shift();
    if (next) next();
    else out--;
  }
}
/** How a list's last whole read went, by its address: how many rows it had, how long its pages were, and its row when it had one only. */
const walked = new Map<string, { rows: number; page: number; only?: string }>();
/** Until when lists are read a page after the other again (ms), and how long that was last time: Propr asked for fewer requests while pages were read side by side. */
let apart = { until: 0, ms: 0 };
const APART_MS = 10 * 60_000;
const APART_MOST_MS = 24 * 3_600_000;
/**
 * Told to slow down: a page after the other for a while, longer each time it happens. Whichever request it was said to:
 * the pages take the room of what is asked beside them. The requests of one pass are told so together: that is once.
 * After a day without it, it starts over.
 */
function slowDown(): void {
  if (Date.now() < apart.until) return;
  const ms = Date.now() - apart.until > APART_MOST_MS ? APART_MS : Math.min(Math.max(APART_MS, apart.ms * 2), APART_MOST_MS);
  apart = { until: Date.now() + ms, ms };
}
/** `fn` over `xs`, several at a time, the answers in the order of `xs`. The first failure is the whole's. */
async function sideBySide<A, B>(xs: A[], fn: (x: A) => Promise<B>, lanes = SIDE_BY_SIDE): Promise<B[]> {
  const got = new Array<B>(xs.length);
  let next = 0;
  let failed = false;
  const lane = async () => {
    // After a failure nothing more is asked for: only what was on its way already.
    while (next < xs.length && !failed) {
      const i = next++;
      try {
        // One that waited for its turn while another failed is not asked for either; nobody reads the answers then.
        await inTurn(async () => {
          if (!failed) got[i] = await fn(xs[i]);
        });
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, xs.length) }, lane));
  return got;
}

/**
 * A list as it was last read, row by row in Propr's order, and since when each row has been as it is. Rows that can no
 * longer change (an order that ended, a fill) and have not for a while are not asked for again every pass: a long-lived
 * account's lists are hundreds of pages of them.
 */
interface Kept<T> {
  rows: T[];
  since: number[];
  at: Map<string, number>;
  /** When it was last read, whatever pages that took. */
  read: number;
  /** When every page of it was last read. */
  whole: number;
}
const kept = new Map<string, Kept<unknown>>();
/** For how long a row has to have been the same, from one read to a later one, before it is left unread: Propr's list may be late with a fill. */
const SETTLED_MS = 10 * 60_000;
/** How often the whole list is read all the same: nothing left unread is believed for longer than that. */
const WHOLE_EVERY_MS = 15 * 60_000;
/** A list of fewer pages is read whole every time, which takes well under a second or two. */
let partFrom = 20;
/** For tests. */
export const setPartFrom = (pages: number): void => void (partFrom = pages);
/** What an order can no longer change from. A status not known here is read every time, like a live one. */
const ENDED = new Set(["filled", "cancelled", "rejected", "expired"]);
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    if (x !== y && (typeof x !== "object" || typeof y !== "object" || JSON.stringify(x) !== JSON.stringify(y))) return false;
  }
  return true;
};
const keep = <T>(key: string, rows: T[], idOf: (x: T) => string, whole: number, since?: number[]): void => {
  const was = kept.get(key) as Kept<T> | undefined;
  const now = Date.now();
  const at = new Map<string, number>();
  rows.forEach((x, i) => at.set(idOf(x), i));
  // A row is as old as it was when it is the same row still.
  since ??= rows.map((x) => {
    const i = was?.at.get(idOf(x));
    return i != null && same(was!.rows[i], x) ? was!.since[i] : now;
  });
  // A list nobody has asked for since is not held on to.
  kept.forEach((k, other) => now - k.read > WHOLE_EVERY_MS && kept.delete(other));
  kept.set(key, { rows, since, at, read: now, whole });
};
/**
 * The list from the pages that can have changed, the rest as it was kept; null when anything is not as it was expected,
 * and the whole list is read as it always was.
 *
 * Which end new rows come in at is not documented, nor whether a filter is honoured, so neither is counted on: the
 * pages are asked for by their place alone, as the whole read asks for them. Asked for are the first page, every page
 * with a row that may still change (a live order, a row not the same for ten minutes yet), and the end of the list.
 * Every row they bring has to be the kept row of that place, by its id: new rows may stand only before the first or
 * after the last of them, all pages have to agree on how many came in at the start, and the list has to end where it
 * did or on a page that brings nothing. A row that moved, went, or came in anywhere else shows as a row out of its
 * place on one of these pages: then nothing kept is used. What does not show is one gone and one come in among the rows
 * left unread, or one of them changed in its place, which Propr gives no reason to expect: the next whole read has it.
 */
async function part<T>(key: string, had: { rows: number; page: number }, page: (offset: number) => Promise<T[]>, idOf: (x: T) => string, final: (x: T) => boolean): Promise<T[] | null> {
  const k = kept.get(key) as Kept<T> | undefined;
  const now = Date.now();
  const n = k?.rows.length ?? 0;
  const step = had.page - 1;
  if (!k || n !== had.rows || now - k.whole >= WHOLE_EVERY_MS || now < k.whole || step < 1) return null;
  const grid: number[] = [];
  for (let at = 0; at < n - 1; at += step) grid.push(at);
  if (grid.length < Math.max(4, partFrom)) return null;
  // The rows that may change stand at one end or at both: the longest run of settled rows between them is left unread.
  const open: number[] = [];
  for (let i = 0; i < n; i++) if (k.read - k.since[i] < SETTLED_MS || !final(k.rows[i])) open.push(i);
  let head = -1;
  let tail = n;
  let gap = 0;
  const marks = [-1, ...open, n];
  for (let i = 0; i + 1 < marks.length; i++) {
    if (marks[i + 1] - marks[i] > gap) {
      gap = marks[i + 1] - marks[i];
      head = marks[i];
      tail = marks[i + 1];
    }
  }
  // The pages over the rows up to `head` and from `tail` on; the first, the last and the one on the last row in any
  // case. The last one, for a list by last change, oldest first: a row that changed stands there now, before the last.
  const last = grid[grid.length - 1];
  const offsets = grid.filter((at) => at === 0 || at === last || at <= head || (tail < n && at + step >= tail));
  if (offsets.length > grid.length - 2) return null;
  offsets.push(n - 1);
  const pages = await sideBySide(offsets, page, Date.now() >= apart.until ? SIDE_BY_SIDE : 1);
  // Propr caps its pages otherwise than it did: a page of one row would no longer say that the list ends there.
  if (pages[0].length !== had.page) return null;
  // Every row read, by its place in the list as it is now.
  const fresh = new Map<number, T>();
  const put = (offset: number, p: T[]): boolean => {
    for (let j = 0; j < p.length; j++) {
      const there = fresh.get(offset + j);
      if (there !== undefined && idOf(there) !== idOf(p[j])) return false;
      fresh.set(offset + j, p[j]);
    }
    return true;
  };
  for (let i = 0; i < pages.length; i++) if (!put(offsets[i], pages[i])) return null;
  // New at the start: rows not kept, before the first kept one.
  let came = 0;
  while (fresh.has(came) && !k.at.has(idOf(fresh.get(came)!))) came++;
  if (came >= step || !fresh.has(came)) return null;
  // They moved the rows along: the first pages are read on until they reach as far as they were meant to.
  let reach = 0;
  while (fresh.has(reach)) reach++;
  for (let more = 0; reach - 1 < head + came; more++) {
    if (more > 2) return null;
    const p = await page(reach - 1);
    if (p.length < 2 || !put(reach - 1, p)) return null;
    while (fresh.has(reach)) reach++;
  }
  // No place may be missing between two of them where it was meant to be read.
  for (let i = 0; i <= head + came; i++) if (!fresh.has(i)) return null;
  // The last kept row among them, always: with it where it was, none went or came in among the rows left unread.
  for (let i = Math.min(tail, n - 1) + came; i <= n - 1 + came; i++) if (!fresh.has(i)) return null;
  // Every row read is the kept row of its place; past the last kept one, rows not kept.
  const after: T[] = [];
  const seen = new Set<string>();
  const places = Array.from(fresh.keys()).sort((a, b) => a - b);
  for (const i of places) {
    const id = idOf(fresh.get(i)!);
    if (seen.has(id)) return null;
    seen.add(id);
    if (i < came) continue;
    if (i - came < n) {
      if (k.at.get(id) !== i - came) return null;
    } else {
      if (k.at.has(id) || i !== n + came + after.length) return null;
      after.push(fresh.get(i)!);
    }
  }
  // The end: the page on the last row brought that row alone and nothing came in at the start, as the whole read
  // has it; or the list is read on from its end until a page brings nothing new, as it always was.
  const lastPage = pages[pages.length - 1];
  if (!(came === 0 && lastPage.length === 1)) {
    for (let more = 0; ; more++) {
      if (more > 3) return null;
      const from = n + came + after.length;
      const p = await page(from);
      let grew = false;
      for (let j = 0; j < p.length; j++) {
        const id = idOf(p[j]);
        if (k.at.has(id) || seen.has(id)) return null;
        seen.add(id);
        after.push(p[j]);
        grew = true;
      }
      if (!grew) break;
    }
  }
  const rows: T[] = [];
  const since: number[] = [];
  const at = Date.now();
  for (let i = 0; i < came; i++) (rows.push(fresh.get(i)!), since.push(at));
  for (let i = 0; i < n; i++) {
    const x = fresh.get(i + came);
    rows.push(x ?? k.rows[i]);
    since.push(x === undefined || same(x, k.rows[i]) ? k.since[i] : at);
  }
  for (const x of after) (rows.push(x), since.push(at));
  keep(key, rows, idOf, k.whole, since);
  return rows;
}

/**
 * Every row of a list, page by page until one brings nothing new (the page size is the server's to cap).
 *
 * A list read before is asked for by the pages it had then, several at a time, with the page after its last row among
 * them: a pass waits for the slowest of them, not for one after the other, and a long-lived account's list is as many
 * pages as it has hundreds of orders. They are the same requests. The list ends as it always did, on a page from where
 * the rows read so far end that brings nothing new: when it has grown since, it is read on from there, a page after the
 * other. Each page begins on the last row of the one before, and has to show the same row there: an order that came in
 * between two answers moves the rows along, and one of them would be in neither. Pages that do not join up (that, or the
 * server cut them shorter than last time, or the list shrank) are not used: the list is read from its start, as it was before.
 */
async function all<T>(path: string, params: Record<string, string>, idOf: (x: T) => string, final?: (x: T) => boolean): Promise<T[]> {
  const got = new Map<string, T>();
  const key = `${path}?${new URLSearchParams(params)}`;
  const page = async (offset: number): Promise<T[]> => {
    const q = new URLSearchParams({ ...params, limit: "100", offset: String(offset) });
    const { data } = await call<{ data?: T[] }>("GET", `${path}?${q}`);
    if (!Array.isArray(data)) throw new ProprNoAnswer("Propr sent a list that cannot be read");
    return data;
  };
  const done = (longest: number): T[] => {
    const rows = Array.from(got.values());
    if (got.size && longest) walked.set(key, { rows: got.size, page: longest, ...(got.size === 1 ? { only: Array.from(got.keys())[0] } : {}) });
    else walked.delete(key);
    if (final && got.size && longest) keep(key, rows, idOf, began);
    else kept.delete(key);
    return rows.slice();
  };
  const began = Date.now();
  let asked = 0;
  let longest = 0;
  const had = walked.get(key);
  // Most of a long list is rows that ended long ago: only the pages that can have changed are asked for, when all is
  // as it was expected. At the first surprise, and every quarter of an hour, the whole list as below.
  if (had && final) {
    // A lost answer here is a few pages lost: asked for again next time, the same few.
    const rows = await part(key, had, page, idOf, final);
    if (rows) {
      walked.set(key, { rows: rows.length, page: had.page });
      return rows.slice();
    }
  }
  if (had && had.page > 1 && Date.now() >= apart.until) {
    const offsets: number[] = [];
    for (let at = 0; at < had.rows - 1 && offsets.length < 399; at += had.page - 1) offsets.push(at);
    offsets.push(had.rows - 1);
    let pages: T[][];
    try {
      pages = await sideBySide(offsets, page);
    } catch (err) {
      walked.delete(key);
      throw err;
    }
    // Each page reaches the one after it, and the row they share is the same one: none was left unread between them.
    const joins = (p: T[], i: number) => {
      if (i === pages.length - 1) return true;
      const shared = p[offsets[i + 1] - offsets[i]];
      return shared !== undefined && pages[i + 1].length > 0 && idOf(shared) === idOf(pages[i + 1][0]);
    };
    if (pages.every(joins)) {
      for (const p of pages) {
        for (const x of p) got.set(idOf(x), x);
        longest = Math.max(longest, p.length);
      }
      // The page on its last row brought that row and nothing after it: the list is as long as it was.
      if (pages[pages.length - 1].length === 1 && got.size === had.rows) return done(longest);
      asked = pages.length;
    }
  }
  // A list of one row (the one position that is on) has no row for two pages to share, and was read a page after the
  // other every time: the row, then the empty page after it, each pass a request longer than the longest list. Both are
  // asked for together. Only the same row with nothing after it is taken for the list as it was; anything else is read
  // from where the first page ends, as it always was.
  if (had?.only != null && Date.now() >= apart.until) {
    let pages: T[][];
    try {
      pages = await sideBySide([0, 1], page);
    } catch (err) {
      walked.delete(key);
      throw err;
    }
    for (const x of pages[0]) got.set(idOf(x), x);
    longest = pages[0].length;
    if (pages[0].length === 1 && idOf(pages[0][0]) === had.only && pages[1].length === 0) return done(longest);
    asked = 1;
  }
  // The account's fills are all needed for its result, and while they cannot be read no trade is managed: a long walk
  // is better than none, though a pass takes as long as it does.
  for (let n = asked; n < 400; n++) {
    const data = await page(got.size);
    const before = got.size;
    for (const x of data) got.set(idOf(x), x);
    longest = Math.max(longest, data.length);
    if (got.size === before) return done(longest);
  }
  walked.delete(key);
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
    const list = named(await all<PxOrder>(`${at(account)}/orders`, plain ? { base: coin } : {}, (o) => o.orderId, (o) => ENDED.has(o.status)));
    const rows = raw ? list : list.map(unpulled);
    return coin && !plain ? rows.filter((o) => o.base === coin) : rows;
  },
  /** A raw list, with what was just cancelled read as such. */
  believed: (rows: PxOrder[]): PxOrder[] => rows.map(unpulled),
  positions: async (account: string) => named(await all<PxPosition>(`${at(account)}/positions`, { status: "open" }, (p) => p.positionId)).filter((p) => Number(p.quantity) > 0),
  fills: (account: string) => all<PxFill>(`${at(account)}/trades`, {}, (t) => t.tradeId, () => true),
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
