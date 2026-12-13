/**
 * What this process fetches from the outside, how often and how much, and
 * how much memory it holds while doing it.
 *
 * The host bills the bytes the server itself pulls in (market data,
 * mostly), and the only way to know which loop is spending them is to count
 * at the door. Every outbound read that matters goes through `metered`
 * (or `noteEgress` for a socket), under a short kind: "hl:allMids",
 * "binance:/fapi/v1/klines", "archive". A line goes to the log every ten
 * minutes with the totals since the last one, the biggest kinds, the
 * process's memory and the size of every cache that registered itself.
 *
 * Counted bytes are the response bodies as they arrive (compressed when the
 * venue compresses), which is what the bill counts; headers and TLS are a
 * small, steady extra on top.
 */

interface Tally {
  requests: number;
  bytes: number;
}

const sinceLog = new Map<string, Tally>();
const sinceStart = new Map<string, Tally>();
let startedAt = Date.now();
let windowStart = Date.now();

function add(map: Map<string, Tally>, kind: string, requests: number, bytes: number): void {
  const t = map.get(kind);
  if (t) {
    t.requests += requests;
    t.bytes += bytes;
  } else map.set(kind, { requests, bytes });
}

/** A request made (`requests` 1) or a socket's frames arrived (`requests` 0), and their bytes. */
export function noteEgress(kind: string, bytes: number, requests = 1): void {
  const b = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  add(sinceLog, kind, requests, b);
  add(sinceStart, kind, requests, b);
}

type BodyResponse = {
  body: any;
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
};

/**
 * The same response, its body counted as it is read. A body nobody reads is
 * not counted, which is right: an unread body is cancelled, not downloaded.
 */
export function metered<R extends BodyResponse>(kind: string, res: R): R {
  if (!res.body) {
    noteEgress(kind, 0);
    return res;
  }
  let bytes = 0;
  let told = false;
  const tell = () => {
    if (told) return;
    told = true;
    noteEgress(kind, bytes);
  };
  const counted = (res.body as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        bytes += chunk.byteLength;
        ctl.enqueue(chunk);
      },
      flush() {
        tell();
      },
    }),
  );
  const Ctor = (res as any).constructor as new (body: unknown, init: unknown) => R;
  try {
    return new Ctor(counted, { status: res.status, statusText: res.statusText, headers: res.headers as any });
  } catch {
    // A response type that cannot be rebuilt is counted by its header, at least.
    noteEgress(kind, Number(res.headers.get("content-length")) || 0);
    return res;
  }
}

/** Every cache that holds market data says how big it is, for the log line. */
const caches = new Map<string, () => number>();
export function registerCache(name: string, size: () => number): void {
  caches.set(name, size);
}

const MB = 1024 * 1024;
const mb = (n: number) => (n / MB).toFixed(n >= 10 * MB ? 0 : 1);

export interface MeterReport {
  since: string;
  minutes: number;
  requests: number;
  bytes: number;
  kinds: { kind: string; requests: number; bytes: number }[];
  memory: { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number };
  caches: Record<string, number>;
}

function report(map: Map<string, Tally>, from: number, now: number): MeterReport {
  const kinds = Array.from(map.entries())
    .map(([kind, t]) => ({ kind, ...t }))
    .sort((a, b) => b.bytes - a.bytes || b.requests - a.requests);
  const m = process.memoryUsage();
  const sizes: Record<string, number> = {};
  for (const [name, size] of Array.from(caches.entries())) {
    try {
      sizes[name] = size();
    } catch {
      /* a cache that cannot say is left out */
    }
  }
  return {
    since: new Date(from).toISOString(),
    minutes: Math.round((now - from) / 60_000),
    requests: kinds.reduce((a, k) => a + k.requests, 0),
    bytes: kinds.reduce((a, k) => a + k.bytes, 0),
    kinds,
    memory: { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers },
    caches: sizes,
  };
}

/** Totals since the process started: the admin view. */
export function meterReport(now = Date.now()): MeterReport {
  return report(sinceStart, startedAt, now);
}

/** One line: the window's totals, its five biggest kinds, memory, caches. */
export function meterLine(r: MeterReport): string {
  const top = r.kinds
    .slice(0, 5)
    .map((k) => `${k.kind} ${k.requests}/${mb(k.bytes)}MB`)
    .join(", ");
  const c = Object.entries(r.caches)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  const m = r.memory;
  return `[meter] ${r.minutes}m out ${r.requests} req ${mb(r.bytes)} MB${top ? ` (${top})` : ""} · mem rss ${mb(m.rss)} heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} ext ${mb(m.external)} MB${c ? ` · ${c}` : ""}`;
}

/** The window's report, and a fresh window. */
export function takeWindow(now = Date.now()): MeterReport {
  const r = report(sinceLog, windowStart, now);
  sinceLog.clear();
  windowStart = now;
  return r;
}

let timer: NodeJS.Timeout | null = null;

/** Every ten minutes by default; `METER_LOG_MS=0` turns the line off. */
export function startMeterLog(every = Number(process.env.METER_LOG_MS ?? "600000")): void {
  if (!(every > 0) || timer) return;
  timer = setInterval(() => console.log(meterLine(takeWindow())), every);
  timer.unref();
}

export function stopMeterLog(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** For tests: everything counted so far, forgotten. */
export function resetMeter(): void {
  sinceLog.clear();
  sinceStart.clear();
  windowStart = Date.now();
  startedAt = windowStart;
}

/** The kind for a URL: the venue and the path, never the query (it can carry an account). */
export function kindOf(prefix: string, url: string): string {
  try {
    return `${prefix}:${new URL(url).pathname}`;
  } catch {
    return prefix;
  }
}
