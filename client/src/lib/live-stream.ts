/**
 * A stream from a venue, kept open: opened again when it closes, and when it has died without saying so.
 *
 * After a laptop's sleep or a change of network a connection can stay "open" and silent for good. A quiet market is
 * silent too, so a silent stream is asked whether it is there, and only one that does not answer is replaced.
 */
const RETRY_MS = 5_000;
const LOOK_MS = 3_000;
/** Silent this long, it is asked. */
export const ASK_MS = 8_000;
/** Without an answer this long after that, it is replaced. */
export const ANSWER_MS = 6_000;
/** A connection still not made after this long is started again. */
const CONNECT_MS = 20_000;

export interface Stream {
  url: string;
  /** Sent once open: what to send us. */
  hello?: string;
  /** Open: what to send with, until it is no longer live. */
  onOpen?: (send: (text: string) => void) => void;
  /** A question the venue always answers. */
  ask: string;
  onText: (text: string) => void;
  /** Open and answering, or not. */
  onLive: (live: boolean) => void;
}

/** Opens it; call what comes back to close it for good. */
export function keepStream({ url, hello, onOpen, ask, onText, onLive }: Stream): () => void {
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** When this socket was started or last said anything, and when it was asked since. */
  let heard = 0;
  let asked: number | null = null;
  const spoke = () => {
    heard = performance.now();
    asked = null;
  };
  const open = () => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    socket = ws;
    spoke();
    // A socket already replaced, or closed for good, says nothing here any more.
    ws.onopen = () => {
      if (ws !== socket) return;
      spoke();
      if (hello) ws.send(hello);
      // A connection on its way out drops what is said on it; the next one is told anew.
      onOpen?.((text) => ws.readyState === WebSocket.OPEN && ws.send(text));
      onLive(true);
    };
    ws.onmessage = (ev) => {
      if (ws !== socket) return;
      spoke();
      onText(ev.data);
    };
    ws.onclose = () => {
      if (ws !== socket) return;
      socket = null;
      onLive(false);
      retry = setTimeout(open, RETRY_MS);
    };
    ws.onerror = () => ws.close();
  };
  const look = setInterval(() => {
    const ws = socket;
    if (!ws) return;
    const now = performance.now();
    const connected = ws.readyState === WebSocket.OPEN;
    // Asked first, however long the silence: a tab in the background looks only once a minute.
    if (connected && asked == null) {
      if (now - heard < ASK_MS) return;
      asked = now;
      ws.send(ask);
      return;
    }
    if (now - (asked ?? heard) < (connected ? ANSWER_MS : CONNECT_MS)) return;
    socket = null;
    ws.close();
    onLive(false);
    open();
  }, LOOK_MS);
  open();
  return () => {
    const ws = socket;
    socket = null;
    clearInterval(look);
    if (retry) clearTimeout(retry);
    ws?.close();
  };
}
