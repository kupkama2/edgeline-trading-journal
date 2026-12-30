/**
 * Passes the steps of Propr's trades on Ownit from the server to the browser add-on, one at a time, in the browser
 * they were started in and in one tab of it. What to do is the server's to say (shared/ownit-follow.ts).
 */
import { FOLLOW, type OwnitSnap, type OwnitStep, type StepAnswer } from "@shared/ownit-follow";
import { apiRequest } from "@/lib/queryClient";
import { said } from "@/lib/format";
import { readOwnit, sendOwnitCancel, sendOwnitExits, sendOwnitReduce, sendOwnitTicket } from "@/lib/ownit-bridge";

const KEY = "edgeline.ownit.runner";
const EVERY_MS = 20_000;
/** After a step the next reading comes sooner: another may be waiting. */
const AGAIN_MS = 4_000;
/** A step not done this long after it was given is not done any more. */
const WITHIN_MS = FOLLOW.validFor;

/** This browser's name, made at the first Start in it. */
export function runnerId(make = false): string | null {
  try {
    let id = localStorage.getItem(KEY);
    if (!id && make) localStorage.setItem(KEY, (id = crypto.randomUUID()));
    return id;
  } catch {
    return null;
  }
}

export const FOLLOW_URL = "/api/call-sheet/ownit/live";
const why = (e: unknown) => said(e).slice(0, 200);
const post = async (body: unknown) => (await apiRequest("POST", FOLLOW_URL, body)).json();

/** One step to the add-on. */
export function passOn(s: OwnitStep, account: string, since = Date.now(), signal?: AbortSignal): Promise<StepAnswer> {
  const now = Date.now();
  // Counted on this browser's clock alone, which may be minutes off the server's: the reading was before the step was made.
  const until = since + WITHIN_MS;
  if (signal?.aborted || !Number.isSafeInteger(s.expiresAt) || now < since || now >= until) {
    return Promise.resolve({ ok: false, pressed: false, text: "Expired or stopped before reaching Ownit. Reading again." });
  }
  const m = { symbol: s.symbol, isLong: s.isLong, guard: { account, until } };
  switch (s.do) {
    case "place":
      return sendOwnitTicket({ ...m, entry: s.entry!, size: s.size!, sl: s.sl!, tp: s.tp! });
    case "cancel":
      return sendOwnitCancel({ ...m, price: s.entry!, size: s.size! });
    case "exits":
      return sendOwnitExits({ ...m, sl: s.sl ?? null, tp: s.tp ?? null });
    case "reduce":
    case "close":
      return sendOwnitReduce({ ...m, pct: s.pct!, dec: s.dec });
  }
}

/** Read Ownit, ask what is to be done, do it and say how it went. Says what kept it from reading, if anything, and whether there was a step. */
export async function followOnce(runner: string, signal?: AbortSignal): Promise<{ problem: string | null; did: boolean }> {
  const since = Date.now();
  const seen = await readOwnit();
  if (signal?.aborted || Date.now() - since >= WITHIN_MS) return { problem: "Reading expired", did: false };
  if ("text" in seen) return { problem: seen.text, did: false };
  const { step } = (await post({ do: "next", runner, snap: seen.snap, expiry: true })) as { step: OwnitStep | null };
  if (!step) return { problem: null, did: false };
  const got = await passOn(step, seen.snap.account, since, signal);
  const result = { ok: got.ok, text: got.text ?? "", pressed: got.pressed, submitted: got.submitted, none: got.none };
  // An answer that does not get through is asked for again: without it the server waits four minutes and counts the step as not known.
  for (let i = 0; ; i++) {
    try {
      await post({ do: "result", runner, id: step.id, result });
      return { problem: null, did: true };
    } catch (e) {
      if (i >= 4) throw e;
      await new Promise((r) => setTimeout(r, 2_000 * (i + 1)));
    }
  }
}
export const startFollow = (snap: OwnitSnap) => post({ do: "start", runner: runnerId(true), snap });
export const stopFollow = () => post({ do: "stop" });

/**
 * While nothing is followed: Ownit is read now and then, so the owner's own trades there are on Home too. Its lists
 * flip for a moment in each reading, so not often, and only while he is looking at Edgeline. After one that failed
 * the next waits longer: the add-on reloads a tab that does not answer.
 */
export const SEEN = { every: 3 * 60_000, failed: 6 * 60_000, busy: 20_000 } as const;
let told = { text: "", at: 0 };
/** Kept on the server, so that every screen that lists an old reading can say why it is old. */
async function missed(text: string): Promise<void> {
  if (text === told.text && Date.now() - told.at < SEEN.failed) return;
  told = { text, at: Date.now() };
  await post({ do: "missed", text: text.slice(0, 200) }).catch(() => {});
}
/** How long until the next: he may only have been using Ownit just now. */
export async function showOnce(): Promise<number> {
  const seen = await readOwnit();
  if ("text" in seen) {
    await missed(seen.text);
    return /using Ownit/i.test(seen.text) ? SEEN.busy : SEEN.failed;
  }
  try {
    await post({ do: "seen", snap: seen.snap });
  } catch (e) {
    await missed(why(e));
    return SEEN.failed;
  }
  told = { text: "", at: 0 };
  return SEEN.every;
}
/** `last`: when any browser last read it. `done`: there is something new to show. */
export async function runSeen(signal: AbortSignal, last: () => number, done: () => void): Promise<void> {
  let due = 0;
  while (!signal.aborted) {
    if (document.visibilityState === "visible" && Date.now() >= Math.max(due, last() + SEEN.every)) {
      // Only for the one reading: a tab that is left open keeps neither the follower nor another tab from it.
      const next = await inOneTab({ ifAvailable: true }, (got) => (got ? showOnce().catch(() => SEEN.failed) : SEEN.busy));
      due = Date.now() + (next ?? SEEN.failed);
      if (next === SEEN.every) done();
    }
    await pause(LOOK_MS, signal);
  }
}
/** How soon it is noticed that he is back at Edgeline. */
const LOOK_MS = 5_000;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((r) => {
    if (signal.aborted) return r();
    const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); r(); };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
const inOneTab = <T,>(how: LockOptions, work: (got: Lock | null) => T | Promise<T>): Promise<T | undefined> => navigator.locks?.request("edgeline-ownit-follow", how, work).catch(() => undefined) ?? Promise.resolve(undefined);

/** Runs until `signal` ends it, in one tab at a time. `say` gets what is in the way, or null. */
export async function runFollow(runner: string, signal: AbortSignal, say: (problem: string | null) => void): Promise<void> {
  if (!navigator.locks) return say("This browser cannot keep it to one tab.");
  await inOneTab({ signal }, async () => {
    while (!signal.aborted) {
      const { problem, did } = await followOnce(runner, signal).catch((e) => ({ problem: why(e), did: false }));
      say(problem);
      await pause(did ? AGAIN_MS : EVERY_MS, signal);
    }
  });
}
