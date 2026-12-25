/**
 * Everything on the account's charts, the same on every device: drawings per market and the terminal's setup
 * (indicators, look, line styles, timeframes, favourites, coach choices, Market Read pins). Each stays where it was
 * always kept, in this browser's storage; this mirrors those keys to the account on the server.
 *
 * - A write to one of them is sent a moment later (the last one to arrive wins).
 * - On sign-in everything newer on the server is taken in; after that, what changed since, every 20 seconds while
 *   the page is in view and whenever it comes back into view.
 * - What the browser has that the server never saw is sent up once, so the first device seeds the rest.
 *
 * Where a chart sits and how big a floating panel is belong to the screen, not the account: those stay local.
 */
import { API_BASE } from "@/lib/queryClient";

/** The server's name for a key: without "edgeline.u<id>.". */
const SYNCED = /^(drawings\.v1\.[A-Za-z0-9._:-]{1,40}|terminal\.[a-z0-9.-]{1,80})$/;
const LOCAL_ONLY = /^terminal\.(market-read\.place|floating-bar)/;
export const syncedKey = (k: string): boolean => SYNCED.test(k) && !LOCAL_ONLY.test(k);

/**
 * Settings read each time they are wanted (the charts looked at last and most), or followed by whoever shows them
 * (useTakenIn, kept): a key belongs here only when every reader does one or the other.
 */
const TAKEN_IN = /^terminal\.(chart-habits|recent|seen-levels|watchlists|favourites|line-styles|drawing-templates|drawing-defaults|draw-mode|toolbar|last-tools|ai-setup|send-log|ownit-sends|hl-hidden-trades|scan-added|list|market-read\.open)(\.|$)/;
/** Whether a key taken in from another device is a setting the Terminal reads when it mounts. */
export const remountsTerminal = (k: string): boolean => k.startsWith("terminal.") && !TAKEN_IN.test(k);

export const CHART_STATE_EVENT = "edgeline:chart-state";

/** What was sent, newest first: each device writes its own rows, so two copies are put together, not one over the other. */
const SEND_LOG = "terminal.send-log.v1";
export const SEND_LOG_KEEP = 50;
/**
 * Two copies of the send log as one: every row of both, newest first. The same rows give the same text on every
 * device, so once all have them there is nothing left to send. A row is never edited: the same text is the same send.
 */
export function mergeSendLogs(a: string, b: string): string {
  const rows = new Map<string, string>();
  for (const raw of [a, b]) {
    try {
      const v = JSON.parse(raw || "[]");
      if (Array.isArray(v)) for (const r of v) if (r && typeof r.at === "string") rows.set(JSON.stringify(r), r.at);
    } catch {
      /* unreadable: the other copy stands */
    }
  }
  const newest = Array.from(rows).sort(([x, xAt], [y, yAt]) => (xAt !== yAt ? (xAt < yAt ? 1 : -1) : x < y ? 1 : -1));
  return `[${newest.slice(0, SEND_LOG_KEEP).map(([r]) => r).join(",")}]`;
}

let account: number | null = null;
let readOnly = false;
let since: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const pending = new Set<string>();
/** Being sent now: a pull must not put back the server's older copy meanwhile. */
const inflight = new Set<string>();
const origSet = typeof Storage !== "undefined" ? Storage.prototype.setItem : null;
const origRemove = typeof Storage !== "undefined" ? Storage.prototype.removeItem : null;

const prefix = () => `edgeline.u${account}.`;
const metaKey = () => `edgeline.u${account}.sync.chart`;
function readMeta(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(metaKey()) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function writeMeta(m: Record<string, string>) {
  try {
    origSet?.call(localStorage, metaKey(), JSON.stringify(m));
  } catch {
    /* kept for this visit only */
  }
}
/** The server key for a browser key of this account, or null when it is not synced. */
function toServer(local: string): string | null {
  if (account == null || !local.startsWith(prefix())) return null;
  const k = local.slice(prefix().length);
  return syncedKey(k) ? k : null;
}

function note(local: string) {
  const k = toServer(local);
  if (!k || readOnly) return;
  pending.add(k);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flush(), 1500);
}

async function flush() {
  timer = null;
  const keys = Array.from(pending);
  pending.clear();
  const meta = readMeta();
  for (const key of keys) {
    inflight.add(key);
    let body = "";
    try {
      body = localStorage.getItem(prefix() + key) ?? "";
    } catch {
      inflight.delete(key);
      continue;
    }
    try {
      const res = await fetch(`${API_BASE}/api/chart-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, body }), credentials: "include" });
      if (res.ok) meta[key] = (await res.json()).updatedAt;
      else if (res.status >= 500) pending.add(key);
    } catch {
      // Offline: tried again with the next change or the next pull.
      pending.add(key);
    }
    inflight.delete(key);
  }
  writeMeta(meta);
}

/** Take in what the server has that is newer than this browser's copy. Returns the keys that changed. */
function apply(items: { key: string; body: string; updatedAt: string }[]): string[] {
  const meta = readMeta();
  const changed: string[] = [];
  for (const got of items) {
    const local = prefix() + got.key;
    const isLog = got.key === SEND_LOG;
    // The log is put together even with a row of this device's own on its way out: skipped, the other's would be written over.
    if (!syncedKey(got.key) || (!isLog && (pending.has(got.key) || inflight.has(got.key)))) continue;
    if (meta[got.key] && meta[got.key] >= got.updatedAt) continue;
    let it = got;
    try {
      const have = localStorage.getItem(local);
      if (isLog && have) {
        it = { ...got, body: mergeSendLogs(have, got.body) };
        // Rows the server's copy lacks (two devices sent within the same moment): sent up again, all of them.
        if (it.body !== got.body) note(local);
      }
      if (it.body) {
        if (have !== it.body) origSet?.call(localStorage, local, it.body);
      } else if (have != null) origRemove?.call(localStorage, local);
      if ((have ?? "") !== it.body) changed.push(it.key);
    } catch {
      continue;
    }
    meta[it.key] = it.updatedAt;
  }
  writeMeta(meta);
  if (changed.length) window.dispatchEvent(new CustomEvent(CHART_STATE_EVENT, { detail: { keys: changed } }));
  return changed;
}

async function pull(first: boolean) {
  if (account == null) return;
  try {
    const q = since && !first ? `?since=${encodeURIComponent(since)}` : "";
    const res = await fetch(`${API_BASE}/api/chart-state${q}`, { credentials: "include" });
    if (!res.ok) return;
    const { now, items } = (await res.json()) as { now: string; items: { key: string; body: string; updatedAt: string }[] };
    apply(items);
    if (first && !readOnly) {
      // What this browser has that the server has never had: sent up, so this device seeds the others.
      const meta = readMeta();
      const known = new Set(items.map((i) => i.key));
      for (let i = 0; i < localStorage.length; i++) {
        const local = localStorage.key(i);
        const k = local ? toServer(local) : null;
        if (k && !known.has(k) && !meta[k]) pending.add(k);
      }
      if (pending.size) void flush();
    }
    since = now;
  } catch {
    /* tried again at the next pull */
  }
}

/** Start for the signed-in account. `demo`: read only, nothing is sent. */
export function startChartSync(id: number, demo: boolean): void {
  if (account === id || !origSet || !origRemove) return;
  account = id;
  readOnly = demo;
  since = null;
  // Every write to one of the chart's keys, wherever it comes from, is noticed here.
  Storage.prototype.setItem = function (k: string, v: string) {
    origSet.call(this, k, v);
    if (this === localStorage) note(k);
  };
  Storage.prototype.removeItem = function (k: string) {
    origRemove.call(this, k);
    if (this === localStorage) note(k);
  };
  void pull(true);
  // One timer and one pair of listeners, whoever is signed in: an account change replaces the last ones.
  stopWatching?.();
  const timer = setInterval(() => {
    if (document.visibilityState === "visible") void pull(false);
  }, 20_000);
  const onVisibility = () => {
    if (document.visibilityState === "visible") void pull(false);
    else if (pending.size) void flush();
  };
  const onHide = () => {
    if (pending.size) void flush();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onHide);
  stopWatching = () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onHide);
    stopWatching = null;
  };
}
let stopWatching: (() => void) | null = null;
