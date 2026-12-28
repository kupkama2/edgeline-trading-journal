/**
 * One WebSocket to Hyperliquid for the whole process.
 *
 * Every loop that wanted a price used to ask for it on its own clock: the
 * tracker every twenty seconds, the alert checker and the rule watch every
 * fifteen, each open tab's marks every minute, each one a fresh copy of
 * every mid on the venue. The venue will push the same thing to one socket
 * instead, and every reader takes the latest copy from memory.
 *
 * Subscriptions are counted: a market is subscribed while something wants
 * it, and dropped when the last one lets go. The socket opens with the
 * first subscription, reconnects with a growing pause when it drops
 * (subscribing again to everything still wanted), and closes after a
 * couple of quiet minutes with nothing wanted. A socket that stops talking
 * is closed and opened again; until it is back, `isLive` says no and the
 * readers ask over HTTP as they used to.
 *
 * Off unless started (`startHlSocket`): tests and scripts never open one.
 * Every frame's bytes go to the meter, under "hl-ws:<channel>".
 */
import WebSocket from "ws";
import { noteEgress } from "./meter";

export type HlSub = { type: "allMids"; dex?: string } | { type: "candle"; coin: string; interval: string };
type Handler = (data: any) => void;

/** What the socket needs from a WebSocket, so tests can hand it a fake. */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  terminate?(): void;
  on(event: "open" | "close" | "error" | "message", fn: (...args: any[]) => void): void;
}
export type SocketFactory = (url: string) => SocketLike;

const OPEN = 1;
const URL_WS = () => process.env.HYPERLIQUID_WS || "wss://api.hyperliquid.xyz/ws";
/** The venue closes a socket that says nothing for a minute. */
const PING_MS = 30_000;
/** No frame at all for this long: the socket is dead whatever it says. */
const SILENT_MS = 90_000;
/** Nothing wanted for this long: the socket is closed. */
const IDLE_MS = 2 * 60_000;
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** Well under the venue's limit per IP; a runaway caller stops here instead of there. */
export const MAX_SUBS = 200;

export const subKey = (s: HlSub): string => (s.type === "allMids" ? `allMids:${s.dex ?? ""}` : `candle:${s.coin}:${s.interval}`);
const wire = (s: HlSub): Record<string, unknown> => (s.type === "allMids" ? (s.dex ? { type: "allMids", dex: s.dex } : { type: "allMids" }) : { type: "candle", coin: s.coin, interval: s.interval });

interface Entry {
  sub: HlSub;
  handlers: Set<Handler>;
  /** A frame has arrived for it since the socket last opened. */
  live: boolean;
  /** When the first of those came, and the last. */
  since: number;
  lastAt: number;
}

export class HlSocket {
  private ws: SocketLike | null = null;
  private subs = new Map<string, Entry>();
  private attempt = 0;
  private retry: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private idleSince: number | null = null;
  private lastFrame = 0;
  private stopped = false;

  constructor(
    private factory: SocketFactory = (url) => new WebSocket(url) as unknown as SocketLike,
    private now: () => number = Date.now,
  ) {}

  /** Subscribe; the function returned lets go. Refused (a no-op) past MAX_SUBS. */
  want(sub: HlSub, handler: Handler): () => void {
    const key = subKey(sub);
    let e = this.subs.get(key);
    if (!e) {
      if (this.subs.size >= MAX_SUBS) return () => {};
      e = { sub, handlers: new Set(), live: false, since: 0, lastAt: 0 };
      this.subs.set(key, e);
      this.idleSince = null;
      if (this.ws?.readyState === OPEN) this.send({ method: "subscribe", subscription: wire(sub) });
      else this.open();
    }
    e.handlers.add(handler);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const cur = this.subs.get(key);
      if (!cur) return;
      cur.handlers.delete(handler);
      if (cur.handlers.size > 0) return;
      this.subs.delete(key);
      if (this.ws?.readyState === OPEN) this.send({ method: "unsubscribe", subscription: wire(sub) });
      if (this.subs.size === 0) this.idleSince = this.now();
    };
  }

  /** Whether frames for this subscription are arriving on an open socket. */
  isLive(sub: HlSub): boolean {
    return this.ws?.readyState === OPEN && this.subs.get(subKey(sub))?.live === true;
  }

  /** Since when frames for this subscription have been arriving without a break, and when the last came. Null: not live. */
  heard(sub: HlSub): { since: number; lastAt: number } | null {
    const e = this.isLive(sub) ? this.subs.get(subKey(sub)) : undefined;
    return e ? { since: e.since, lastAt: e.lastAt } : null;
  }

  get size(): number {
    return this.subs.size;
  }

  get connected(): boolean {
    return this.ws?.readyState === OPEN;
  }

  /** Every so often: a silent socket is replaced, an idle one closed. */
  tick(): void {
    const now = this.now();
    if (this.ws && this.ws.readyState === OPEN && now - this.lastFrame > SILENT_MS) {
      this.drop();
      this.open();
      return;
    }
    if (this.subs.size === 0 && this.ws && this.idleSince != null && now - this.idleSince > IDLE_MS) {
      const ws = this.ws;
      this.ws = null;
      this.clearPing();
      try {
        ws.close();
      } catch {
        /* closing */
      }
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.drop();
    this.subs.clear();
  }

  private open(): void {
    if (this.stopped || this.ws || this.retry) return;
    let ws: SocketLike;
    try {
      ws = this.factory(URL_WS());
    } catch {
      this.later();
      return;
    }
    this.ws = ws;
    this.lastFrame = this.now();
    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastFrame = this.now();
      for (const e of Array.from(this.subs.values())) {
        e.live = false;
        this.send({ method: "subscribe", subscription: wire(e.sub) });
      }
      this.clearPing();
      this.ping = setInterval(() => this.send({ method: "ping" }), PING_MS);
      this.ping.unref?.();
    });
    ws.on("message", (raw: unknown) => {
      if (this.ws !== ws) return;
      this.lastFrame = this.now();
      const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
      let msg: any;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      const channel = typeof msg?.channel === "string" ? msg.channel : "other";
      noteEgress(`hl-ws:${channel}`, Buffer.byteLength(text), 0);
      this.route(channel, msg?.data);
    });
    const gone = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPing();
      for (const e of Array.from(this.subs.values())) e.live = false;
      if (this.subs.size > 0) this.later();
    };
    ws.on("close", gone);
    ws.on("error", () => {
      try {
        ws.terminate ? ws.terminate() : ws.close();
      } catch {
        /* already gone */
      }
      gone();
    });
  }

  private route(channel: string, data: any): void {
    if (!data) return;
    let key: string | null = null;
    if (channel === "allMids") {
      const mids = data?.mids && typeof data.mids === "object" ? data.mids : null;
      if (!mids) return;
      // A builder book's feed keys its markets "dex:COIN"; the venue's own does not.
      const first = Object.keys(mids).find((k) => k.includes(":"));
      const dex = typeof data.dex === "string" && data.dex ? data.dex : first ? first.slice(0, first.indexOf(":")) : "";
      key = `allMids:${dex}`;
    } else if (channel === "candle") {
      if (typeof data?.s !== "string" || typeof data?.i !== "string") return;
      key = `candle:${data.s}:${data.i}`;
    }
    if (!key) return;
    const e = this.subs.get(key);
    if (!e) return;
    e.lastAt = this.now();
    if (!e.live) e.since = e.lastAt;
    e.live = true;
    for (const h of Array.from(e.handlers)) {
      try {
        h(data);
      } catch {
        /* one reader's mistake is not the socket's */
      }
    }
  }

  private send(msg: unknown): void {
    try {
      if (this.ws?.readyState === OPEN) this.ws.send(JSON.stringify(msg));
    } catch {
      /* the close handler deals with it */
    }
  }

  private later(): void {
    if (this.stopped || this.retry) return;
    const wait = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt += 1;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.subs.size > 0) this.open();
    }, wait);
    this.retry.unref?.();
  }

  private clearPing(): void {
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
  }

  private drop(): void {
    this.clearPing();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.terminate ? ws.terminate() : ws.close();
    } catch {
      /* gone */
    }
  }
}

/* ------------------------------ the process's one ------------------------------ */

let shared: HlSocket | null = null;
let ticker: NodeJS.Timeout | null = null;

/** The socket, once started; null in tests and scripts, where every reader asks over HTTP. */
export const hlSocket = (): HlSocket | null => shared;

export function startHlSocket(factory?: SocketFactory): HlSocket {
  if (shared) return shared;
  shared = new HlSocket(factory);
  ticker = setInterval(() => shared?.tick(), 15_000);
  ticker.unref();
  return shared;
}

export function stopHlSocket(): void {
  shared?.stop();
  shared = null;
  if (ticker) clearInterval(ticker);
  ticker = null;
}
