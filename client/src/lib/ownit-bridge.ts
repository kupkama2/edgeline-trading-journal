/**
 * Ownit, through the reader's own browser add-on ("Martin Trade Ticket", 0.16 or later).
 *
 * Ownit has no API: an order there is its page's form, filled in the reader's signed-in tab. The add-on does that
 * and listens on this page for a ticket; this file is the page's half. Whether the add-on also presses Ownit's
 * button is its own setting ("Submit automatically"), which it reports here so the button can say what will happen.
 */
import { useEffect, useState } from "react";
import type { OwnitSnap } from "@shared/ownit-follow";

/** For a step nobody pressed for: the add-on does it only on this account, before this moment, and not while the reader is using Ownit. */
export interface OwnitGuard {
  account: string;
  /** Milliseconds. */
  until: number;
}
export interface OwnitTicket {
  guard?: OwnitGuard;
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
  /** 0.23: whether Ownit's button was pressed. Not there when that is not known. */
  pressed?: boolean;
  text: string;
}

export interface OwnitBridge {
  version: string;
  submit: boolean;
  /** 0.18 or later: it can move an Ownit stop or target. */
  exits: boolean;
  /** 0.23 or later: it can read Ownit's positions and orders, and take one waiting order back. */
  read: boolean;
}
/** What the add-on on this page said it can do, for code outside a component. */
const can = { exits: false, reduce: false, entry: false };
/** Whether an add-on that moves Ownit's exits has said hello on this page (for code outside a component). */
export const ownitMovesExits = () => can.exits;
/** 0.19 or later: it can take a share of an Ownit position off (at a price, or now). */
export const ownitReduces = () => can.reduce;
/** 0.19 or later: it can move a waiting Ownit entry (cancel and place again). */
export const ownitMovesEntry = () => can.entry;

/**
 * The add-on was reloaded or updated while this page stayed open: its script here has lost its link and nothing
 * sent to Ownit from this page arrives until the page is reloaded. The add-on (0.19) says so once.
 */
let lost = false;
const lostHeard = new Set<() => void>();
export const ownitLinkLost = () => lost;
export function onOwnitLinkLost(fn: () => void): () => void {
  lostHeard.add(fn);
  return () => void lostHeard.delete(fn);
}
// Listened for on every page, not only where the ticket is: a stop is moved from many places.
if (typeof window !== "undefined") {
  window.addEventListener("message", (ev) => {
    if (!(ev.source === window && ev.origin === location.origin && ev.data?.source === "trade-ticket")) return;
    if (ev.data.type === "ready") Object.assign(can, { exits: ev.data.exits === true, reduce: ev.data.reduce === true, entry: ev.data.entry === true });
    else if (ev.data.type === "gone" && !lost) {
      lost = true;
      Object.assign(can, { exits: false, reduce: false, entry: false });
      lostHeard.forEach((fn) => fn());
    }
  });
  window.postMessage({ source: "edgeline", type: "hello" }, location.origin);
}

/** Whether the add-on is on this page, its version, and whether it submits on its own. Null while there is none. */
export function useOwnitBridge(): OwnitBridge | null {
  const [ready, setReady] = useState<OwnitBridge | null>(null);
  useEffect(() => {
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== "ready") return;
      setReady({ version: String(ev.data.version ?? ""), submit: ev.data.submit !== false, exits: ev.data.exits === true, read: ev.data.read === true });
    };
    window.addEventListener("message", on);
    const off = onOwnitLinkLost(() => setReady(null));
    // The add-on says hello when it loads; asked again here in case it did so before this page listened, and when the tab is looked at again (its setting may have changed).
    const ask = () => window.postMessage({ source: "edgeline", type: "hello" }, location.origin);
    ask();
    window.addEventListener("focus", ask);
    return () => {
      window.removeEventListener("message", on);
      window.removeEventListener("focus", ask);
      off();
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
 *
 * Two waits, because a reload takes up to 20 seconds on the add-on's side: the add-on (0.17 or later) says
 * "ownit-reloading" at once, and "ownit-reloaded" when the tab is back or it gave up. A few seconds without either
 * means an add-on that does not know the message, which is said; once it was heard, the answer gets the long wait.
 */
export function reloadOwnitTab(heardMs = 4_000, doneMs = 25_000): Promise<OwnitResult> {
  const id = `${Date.now()}-${++seq}`;
  return new Promise((resolve) => {
    const done = (r: OwnitResult) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(r);
    };
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.id !== id) return;
      if (ev.data.type === "ownit-reloading") {
        clearTimeout(timer);
        timer = setTimeout(() => done({ ok: false, text: "Ownit did not finish loading. Look at the Ownit tab." }), doneMs);
      } else if (ev.data.type === "ownit-reloaded") done(ev.data.result ?? { ok: true, text: "Ownit reloaded." });
    };
    let timer = setTimeout(() => done({ ok: false, text: "The add-on did not answer: it needs the update that can reload Ownit (0.17). Reload the Ownit tab by hand." }), heardMs);
    window.addEventListener("message", on);
    window.postMessage({ source: "edgeline", type: "ownit-reload", id }, location.origin);
  });
}

/**
 * Move the stop and/or target on Ownit for one market and side (add-on 0.18): every order of it there, the open
 * position's exits and the limits waiting, is set to the new price and read back.
 */
export function sendOwnitExits(exits: { symbol: string; isLong: boolean; sl?: string | null; tp?: string | null; guard?: OwnitGuard }, timeoutMs = 90_000): Promise<OwnitResult> {
  const id = `${Date.now()}-${++seq}`;
  return new Promise((resolve) => {
    const done = (r: OwnitResult) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(r);
    };
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== "ownit-exits-result" || ev.data.id !== id) return;
      done(ev.data.result ?? { ok: false, text: "The add-on answered nothing." });
    };
    const timer = setTimeout(() => done({ ok: false, text: "The add-on did not answer in time. Look at Ownit." }), timeoutMs);
    window.addEventListener("message", on);
    window.postMessage({ source: "edgeline", type: "ownit-exits", id, exits }, location.origin);
  });
}

/** One question to the add-on and its one answer. */
function askAddOn(type: string, answer: string, body: Record<string, unknown>, timeoutMs: number): Promise<OwnitResult & { none?: boolean }> {
  const id = `${Date.now()}-${++seq}`;
  return new Promise((resolve) => {
    const done = (r: OwnitResult) => {
      window.removeEventListener("message", on);
      clearTimeout(timer);
      resolve(r);
    };
    const on = (ev: MessageEvent) => {
      if (ev.source !== window || ev.origin !== location.origin || ev.data?.source !== "trade-ticket" || ev.data.type !== answer || ev.data.id !== id) return;
      done(ev.data.result ?? { ok: false, text: "The add-on answered nothing." });
    };
    const timer = setTimeout(() => done({ ok: false, text: "The add-on did not answer in time. Look at Ownit before trying again." }), timeoutMs);
    window.addEventListener("message", on);
    window.postMessage({ source: "edgeline", type, id, ...body }, location.origin);
  });
}

/**
 * Take a share of an open Ownit position off (add-on 0.19): a reduce-only limit at `price`, or with no price a
 * reduce-only market order now. The share is of the position as Ownit shows it. `none`: no such position there.
 */
export const sendOwnitReduce = (reduce: { symbol: string; isLong: boolean; pct: number; price?: string | null; dec?: number; guard?: OwnitGuard }, timeoutMs = 60_000) =>
  askAddOn("ownit-reduce", "ownit-reduce-result", { reduce }, timeoutMs);

/**
 * Move a waiting Ownit limit from one entry price to another (add-on 0.19). Ownit cannot edit a limit's price, so
 * the add-on cancels it and places it again with the same size, stop and target. `none`: no such limit there.
 */
export const sendOwnitEntry = (move: { symbol: string; isLong: boolean; from: string; to: string }, timeoutMs = 90_000) =>
  askAddOn("ownit-entry", "ownit-entry-result", { move }, timeoutMs);

/** Ownit's account, positions and orders as its page shows them (add-on 0.23). Nothing is changed there. */
export async function readOwnit(timeoutMs = 30_000): Promise<{ snap: OwnitSnap } | { text: string }> {
  const r = (await askAddOn("ownit-read", "ownit-read-result", {}, timeoutMs)) as OwnitResult & { snap?: OwnitSnap };
  return r.ok && r.snap ? { snap: r.snap } : { text: r.text || "Ownit could not be read." };
}
/** Take one waiting Ownit limit back, the one at this price and of this size (add-on 0.23). `none`: no such limit there. */
export const sendOwnitCancel = (cancel: { symbol: string; isLong: boolean; price: string; size: string; guard?: OwnitGuard }, timeoutMs = 60_000) =>
  askAddOn("ownit-cancel", "ownit-cancel-result", { cancel }, timeoutMs);
