/**
 * The relay: the trader's own machine asking Binance on the server's behalf.
 *
 * Binance answers by address, and the server's address is the problem —
 * a US host gets a 451, a host whose outbound IP it shares with strangers
 * gets rate-banned for their sins. The trader's own connection is refused
 * nothing. So a small program (public/relay/edgeline-relay.mjs) runs where
 * the trader is, holds the key, and keeps one outbound WebSocket open to
 * here. Every signed call the server would have made to Binance for that
 * account is sent down that socket instead and answered from the relay's
 * address, and the venue's user-data stream is opened by the relay and its
 * events forwarded. Nothing above this module knows the difference: the
 * tracker, the terminal and the sync see a Binance that answers.
 *
 * Wire format, one JSON object per message:
 *   relay → server   {t:"hello", env, canTrade, keyHint, features?: ["public"]}
 *   server → relay   {t:"req", id, method:"GET", path, params, public:true} — a plain market-data read, unsigned
 *   server → relay   {t:"req", id, method, base, path, params}
 *   relay → server   {t:"res", id, status, body}            body: the venue's text
 *   relay → server   {t:"event", msg}                       a user-data stream event
 *   either           {t:"ping"} / {t:"pong"}
 */
import type { Server as HttpServer, IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { accountByRelayToken, setRelayFacts } from "./storage";
import { notify } from "./events";

const TIMEOUT_MS = 25_000;

interface Relay {
  ws: WebSocket;
  userId: number;
  account: string;
  accountId: number;
  env: "live" | "testnet";
  canTrade: boolean;
  keyHint: string;
  /** What this copy of the relay can do beyond signed calls: "public" is a plain market-data GET. */
  features: string[];
  /**
   * Whether the relay's Binance user-data stream is open, when it says
   * ("stream-state" in its features). Null from a copy that does not say:
   * connected is then taken for streaming, as before.
   */
  streamUp: boolean | null;
  connectedAt: number;
  lastSeenAt: number;
  pending: Map<number, { resolve: (r: { status: number; body: string }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
}

const relays = new Map<string, Relay>();
const keyOf = (userId: number, account: string) => `${userId}:${account}`;
let nextId = 1;
let onEvent: ((userId: number, account: string, msg: unknown) => void) | null = null;

/** The terminal registers what to do with a user-data event the relay forwards. */
export function setRelayEventHandler(fn: (userId: number, account: string, msg: unknown) => void): void {
  onEvent = fn;
}

export function relayConnected(userId: number, account: string): boolean {
  const r = relays.get(keyOf(userId, account));
  return !!r && r.ws.readyState === r.ws.OPEN;
}

/**
 * Whether fills on this account reach the journal as they happen: the
 * relay is connected AND its stream to Binance is open. A relay can be
 * linked to the journal with no stream behind it (a listen key refused,
 * the home network back but the stream not yet), and a pass that leaned
 * on it then saw nothing until the next full read.
 */
export function relayStreaming(userId: number, account: string): boolean {
  const r = relays.get(keyOf(userId, account));
  return !!r && r.ws.readyState === r.ws.OPEN && r.streamUp !== false;
}

export function relayStatus(userId: number, account: string): { connected: boolean; lastSeenAt: string | null; env: string | null; canTrade: boolean | null } {
  const r = relays.get(keyOf(userId, account));
  if (!r) return { connected: false, lastSeenAt: null, env: null, canTrade: null };
  return { connected: r.ws.readyState === r.ws.OPEN, lastSeenAt: new Date(r.lastSeenAt).toISOString(), env: r.env, canTrade: r.canTrade };
}

export class RelayUnavailable extends Error {
  constructor(account: string) {
    super(`${account}'s relay is not connected. Start it on your machine (Settings → the account → Relay).`);
  }
}

/** One signed call, made by the relay from where it is. Resolves with the venue's status and body text. */
export function relayCall(
  userId: number,
  account: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  base: string,
  path: string,
  params: Record<string, string | number | undefined>,
): Promise<{ status: number; body: string }> {
  const r = relays.get(keyOf(userId, account));
  if (!r || r.ws.readyState !== r.ws.OPEN) return Promise.reject(new RelayUnavailable(account));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      r.pending.delete(id);
      reject(new Error(`${account}'s relay did not answer in ${TIMEOUT_MS / 1000}s (${method} ${path}).`));
    }, TIMEOUT_MS);
    timer.unref?.();
    r.pending.set(id, { resolve, reject, timer });
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined) clean[k] = v;
    r.ws.send(JSON.stringify({ t: "req", id, method, base, path, params: clean }));
  });
}

/**
 * A connected relay of this person's that can make public market-data
 * reads, if any: the account it belongs to. A relay that is connected but
 * an older copy (no "public" in its hello) is reported as such, so the
 * page can say to update it.
 */
export function publicRelayFor(userId: number): { account: string | null; outdated: boolean } {
  let outdated = false;
  for (const r of Array.from(relays.values())) {
    // A live relay only: a testnet one would answer with the testnet's market, presented as Binance's.
    if (r.userId !== userId || r.ws.readyState !== r.ws.OPEN || r.env !== "live") continue;
    if (r.features.includes("public")) return { account: r.account, outdated: false };
    outdated = true;
  }
  return { account: null, outdated };
}

/** A plain public GET on Binance's futures host, made by the relay: market data, no key, no signature. */
export function relayPublic(userId: number, account: string, path: string, params: Record<string, string | number | undefined>): Promise<{ status: number; body: string }> {
  const r = relays.get(keyOf(userId, account));
  if (!r || r.ws.readyState !== r.ws.OPEN) return Promise.reject(new RelayUnavailable(account));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      r.pending.delete(id);
      reject(new Error(`${account}'s relay did not answer in ${TIMEOUT_MS / 1000}s (GET ${path}).`));
    }, TIMEOUT_MS);
    timer.unref?.();
    r.pending.set(id, { resolve, reject, timer });
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined) clean[k] = v;
    // A real base, though the relay ignores it for a public read: copies of the relay from before this
    // parsed the base first and answered an empty one with "Invalid URL", so no market data ever came back.
    r.ws.send(JSON.stringify({ t: "req", id, method: "GET", base: "https://fapi.binance.com", path, params: clean, public: true }));
  });
}

function dropRelay(key: string, why: string): void {
  const r = relays.get(key);
  if (!r) return;
  relays.delete(key);
  for (const [, p] of Array.from(r.pending.entries())) {
    clearTimeout(p.timer);
    p.reject(new Error(`${r.account}'s relay went away (${why}).`));
  }
  r.pending.clear();
}

/** The address an upgrade asked for, or null when it is not one. */
export function upgradeUrl(raw: string | undefined): URL | null {
  return URL.canParse(raw ?? "/", "http://x") ? new URL(raw ?? "/", "http://x") : null;
}

/** The socket endpoint, on the app's own server: wss://<site>/api/relay/ws?token=… */
export function attachRelay(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req: IncomingMessage, socket, head) => {
    const url = upgradeUrl(req.url);
    if (!url) return void socket.destroy();
    if (url.pathname !== "/api/relay/ws") {
      /*
       * Not the relay's. In development the page's own hot-reload socket
       * upgrades on this server and has its own listener to answer it; in
       * production this is the only one, and a socket nobody answers stays
       * open for good, one more for every request that asks.
       */
      if (httpServer.listenerCount("upgrade") <= 1) socket.destroy();
      return;
    }
    // Once a socket is handed over for an upgrade, an error on it is ours to hear: unheard, a peer hanging up during the lookup below takes the process down.
    socket.on("error", () => socket.destroy());
    const token = url.searchParams.get("token") ?? "";
    void accountByRelayToken(token).then(
      (acct) => {
        if (!acct) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          const key = keyOf(acct.userId, acct.name);
          // One relay per account: a second one replaces the first.
          const was = relays.get(key);
          if (was) {
            dropRelay(key, "replaced");
            try {
              was.ws.close(4000, "replaced by a newer relay");
            } catch {
              /* already gone */
            }
          }
          const relay: Relay = {
            features: [],
            streamUp: null,
            ws,
            userId: acct.userId,
            account: acct.name,
            accountId: acct.id,
            env: acct.binanceEnv === "testnet" ? "testnet" : "live",
            canTrade: acct.binanceTrade,
            keyHint: acct.binanceKey ?? "",
            connectedAt: Date.now(),
            lastSeenAt: Date.now(),
            pending: new Map(),
          };
          relays.set(key, relay);
          console.log(`[relay] ${acct.name}: connected`);
          notify(acct.userId, "settings");
          ws.on("message", (data) => {
            relay.lastSeenAt = Date.now();
            let m: any;
            try {
              m = JSON.parse(String(data));
            } catch {
              return;
            }
            if (m?.t === "res") {
              const p = relay.pending.get(Number(m.id));
              if (!p) return;
              relay.pending.delete(Number(m.id));
              clearTimeout(p.timer);
              p.resolve({ status: Number(m.status) || 0, body: typeof m.body === "string" ? m.body : JSON.stringify(m.body ?? null) });
            } else if (m?.t === "event") {
              // An event proves the stream is up, whatever was last said.
              if (relay.streamUp === false) relay.streamUp = true;
              onEvent?.(relay.userId, relay.account, m.msg);
            } else if (m?.t === "stream") {
              relay.streamUp = !!m.up;
            } else if (m?.t === "hello") {
              relay.env = m.env === "testnet" ? "testnet" : "live";
              relay.canTrade = !!m.canTrade;
              relay.keyHint = typeof m.keyHint === "string" ? m.keyHint.slice(-8) : "";
              relay.features = Array.isArray(m.features) ? m.features.filter((f: unknown) => typeof f === "string").slice(0, 10) : [];
              // A copy that reports its stream starts as "not yet"; one that does not is taken at its word by being connected.
              relay.streamUp = relay.features.includes("stream-state") ? (relay.streamUp ?? false) : null;
              void setRelayFacts(relay.accountId, { binanceEnv: relay.env, binanceTrade: relay.canTrade, binanceKeyHint: relay.keyHint })
                .then(() => notify(relay.userId, "settings"))
                .catch(() => {});
            } else if (m?.t === "ping") {
              ws.send(JSON.stringify({ t: "pong" }));
            }
          });
          ws.on("close", () => {
            if (relays.get(key) === relay) {
              dropRelay(key, "closed");
              console.log(`[relay] ${acct.name}: disconnected`);
              notify(acct.userId, "settings");
            }
          });
          ws.on("error", () => {
            /* close follows */
          });
        });
      },
      () => {
        socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
        socket.destroy();
      },
    );
  });
}

/** For tests and shutdown. */
export function closeRelays(): void {
  for (const key of Array.from(relays.keys())) {
    const r = relays.get(key)!;
    dropRelay(key, "server closing");
    try {
      r.ws.close();
    } catch {
      /* gone */
    }
  }
}
