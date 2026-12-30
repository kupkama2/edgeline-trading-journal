/**
 * Hyperliquid's candles as they happen, for every chart of this tab over one connection.
 *
 * The venue takes ten connections from one address and thirty new ones a minute. A connection for each chart, made
 * anew at every switch of market or timeframe, went over that after a while of walking through markets in a few tabs,
 * and the charts then stood still. Now a chart joins the one connection and leaves it, and a switch opens nothing.
 */
import { keepStream } from "./live-stream";

const HL_WS = (import.meta as any).env?.VITE_HYPERLIQUID_WS ?? "wss://api.hyperliquid.xyz/ws";
/** Kept this long with no chart on it: the next one is live at once. */
const IDLE_MS = 60_000;

interface Reader {
  onBar: (bar: any) => void;
  onLive: (live: boolean) => void;
}
/** The charts by what they are sent: "SOL|15m". */
const readers = new Map<string, Set<Reader>>();
/** Sends on the open connection; null while there is none. */
let say: ((text: string) => void) | null = null;
let close: (() => void) | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;

const ask = (method: "subscribe" | "unsubscribe", key: string) => {
  const [coin, interval] = key.split("|");
  say?.(JSON.stringify({ method, subscription: { type: "candle", coin, interval } }));
};

function open(): void {
  close = keepStream({
    url: HL_WS,
    ask: '{"method":"ping"}',
    onOpen: (send) => {
      say = send;
      readers.forEach((_, key) => ask("subscribe", key));
    },
    onLive: (on) => {
      if (!on) say = null;
      readers.forEach((all) => all.forEach((r) => r.onLive(on)));
    },
    onText: (text) => {
      let msg: any;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      // { channel: "candle", data: { t, o, h, l, c, v, s, i } }
      if (msg.channel === "candle") readers.get(`${msg.data?.s}|${msg.data?.i}`)?.forEach((r) => r.onBar(msg.data));
    },
  });
}

/** One market and timeframe's candles until the function returned is called. */
export function hlCandles(coin: string, interval: string, reader: Reader): () => void {
  const key = `${coin}|${interval}`;
  if (idle) clearTimeout(idle);
  idle = null;
  const all = readers.get(key);
  if (all) all.add(reader);
  else {
    readers.set(key, new Set([reader]));
    ask("subscribe", key);
  }
  if (say) reader.onLive(true);
  if (!close) open();
  return () => {
    const mine = readers.get(key);
    if (!mine?.delete(reader)) return;
    if (mine.size === 0) {
      readers.delete(key);
      ask("unsubscribe", key);
    }
    if (readers.size > 0) return;
    idle = setTimeout(() => {
      close?.();
      close = say = idle = null;
    }, IDLE_MS);
  };
}
