/**
 * Ownit, through the reader's own browser add-on ("Martin Trade Ticket", 0.16 or later).
 *
 * Ownit has no API: an order there is its page's form, filled in the reader's signed-in tab. The add-on does that
 * and listens on this page for a ticket; this file is the page's half. Whether the add-on also presses Ownit's
 * button is its own setting ("Submit automatically"), which it reports here so the button can say what will happen.
 */
import { useEffect, useState } from "react";

export interface OwnitTicket {
  symbol: string;
  isLong: boolean;
  entry: string;
  tp: string;
  sl: string;
  size: string;
}
export interface OwnitResult {
  ok: boolean;
  submitted?: boolean;
  text: string;
}

/** Whether the add-on is on this page, its version, and whether it submits on its own. Null while there is none. */
export function useOwnitBridge(): { version: string; submit: boolean } | null {
  const [ready, setReady] = useState<{ version: string; submit: boolean } | null>(null);
  useEffect(() => {
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== "ready") return;
      setReady({ version: String(ev.data.version ?? ""), submit: ev.data.submit !== false });
    };
    window.addEventListener("message", on);
    // The add-on says hello when it loads; asked again here in case it did so before this page listened, and when the tab is looked at again (its setting may have changed).
    const ask = () => window.postMessage({ source: "edgeline", type: "hello" }, location.origin);
    ask();
    window.addEventListener("focus", ask);
    return () => {
      window.removeEventListener("message", on);
      window.removeEventListener("focus", ask);
    };
  }, []);
  return ready;
}

let seq = 0;
export function sendOwnitTicket(ticket: OwnitTicket, timeoutMs = 45_000): Promise<OwnitResult> {
  const id = `${Date.now()}-${++seq}`;
  return new Promise((resolve) => {
    const done = (r: OwnitResult) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(r);
    };
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== "ownit-result" || ev.data.id !== id) return;
      done(ev.data.result ?? { ok: false, text: "The add-on answered nothing." });
    };
    const timer = setTimeout(() => done({ ok: false, text: "The add-on did not answer in time. Look at Ownit before trying again." }), timeoutMs);
    window.addEventListener("message", on);
    window.postMessage({ source: "edgeline", type: "ownit-ticket", id, ticket }, location.origin);
  });
}

/**
 * Ask the add-on to reload the Ownit tab (a tab that stopped answering, or one that never finished loading).
 * The add-on answers "ownit-reloaded"; one that does not know the message yet stays silent, which is said.
 */
export function reloadOwnitTab(timeoutMs = 4_000): Promise<OwnitResult> {
  const id = `${Date.now()}-${++seq}`;
  return new Promise((resolve) => {
    const done = (r: OwnitResult) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(r);
    };
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== "ownit-reloaded" || ev.data.id !== id) return;
      done(ev.data.result ?? { ok: true, text: "Ownit reloaded." });
    };
    const timer = setTimeout(() => done({ ok: false, text: "The add-on did not answer: it needs the update that can reload Ownit. Reload the Ownit tab by hand." }), timeoutMs);
    window.addEventListener("message", on);
    window.postMessage({ source: "edgeline", type: "ownit-reload", id }, location.origin);
  });
}
