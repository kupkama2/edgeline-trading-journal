/**
 * The level scoring was rewritten for speed (no list of bar numbers for each level; settled outcomes kept across
 * the documents that follow one another). It must say exactly what it said before: these scores are what the page
 * tells the reader about a coach's levels. The scoring as it was is kept here, word for word, and the two are
 * compared on generated levels and candles, through the changes a page's candles go through.
 */
import { describe, expect, it } from "vitest";
import type { CandleDoc } from "../shared/call-sheet";
import { withLivePrice } from "../shared/call-sheet-live";
import { LEVEL_THRESH, levelOutcome, scoreLevel, type CallLevel, type LevelOutcome } from "../shared/call-sheet-view";

/* ------------------------- the scoring as it was -------------------------- */
const DAY_W = 86400;
const SWING_W = 864000;
const REACT_W = 21600;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const r3 = (x: number) => Math.round(x * 1e3) / 1e3;
function oldScoreFresh(lv: CallLevel, at: number, cd: CandleDoc, inst: string): LevelOutcome | null {
  if (typeof lv.price !== "number" || !cd.t?.length) return null;
  const lo = lv.price;
  const hi = lv.priceHigh || lo;
  const T = (LEVEL_THRESH[inst] ?? 0.003) * lo;
  const { t, o, h, l, c, tf } = cd as Required<Pick<CandleDoc, "t" | "o" | "h" | "l" | "c" | "tf">>;
  // The bars are in order of time: the first one still open at `at` is found by halving, not by walking them all.
  let a = 0;
  let b = t.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (t[m] + tf > at) b = m;
    else a = m + 1;
  }
  const idx: number[] = [];
  for (let i = a; i < t.length; i++) idx.push(i);
  if (!idx.length) return { status: "waiting" };
  const p0 = o[idx[0]];
  let side = lo <= p0 && p0 <= hi ? "inside" : p0 < lo ? "below" : "above";
  const end = at + (lv.horizon === "swing" ? SWING_W : DAY_W);
  const dataEnd = t[t.length - 1] + tf;
  const complete = dataEnd >= end;
  let near = side === "below" ? lo : hi;
  let far = side === "below" ? hi : lo;
  const out: LevelOutcome = { side, refPrice: p0, threshold: r4(T) };
  let touch: number | null = null;
  for (const i of idx) {
    if (t[i] >= end) break;
    if (side === "inside" || (side === "below" && h[i] >= near) || (side === "above" && l[i] <= near)) {
      touch = i;
      break;
    }
  }
  if (touch == null) {
    out.status = complete ? "not_reached" : "waiting";
    const seg = idx.filter((i) => t[i] < end);
    out.closest = seg.length ? r4(Math.min(...seg.map((i) => Math.abs((side === "below" ? h[i] : l[i]) - near)))) : null;
    return out;
  }
  if (side === "inside") {
    side = c[touch] <= lo ? "below" : "above";
    near = side === "below" ? lo : hi;
    far = side === "below" ? hi : lo;
  }
  out.touchedAt = t[touch];
  let over = 0;
  let bounce = 0;
  let verdict: string | null = null;
  let frozen: number | null = null;
  const rend = Math.min(t[touch] + REACT_W, end);
  for (let i = touch; i < t.length; i++) {
    if (t[i] >= rend) break;
    const beyond = side === "below" ? h[i] - far : far - l[i];
    const back = side === "below" ? near - (i === touch ? c[i] : l[i]) : (i === touch ? c[i] : h[i]) - near;
    if (verdict !== "held") over = Math.max(over, beyond);
    if (verdict == null && over >= T) verdict = "broke";
    if (verdict !== "broke") {
      bounce = Math.max(bounce, back);
      if (verdict == null && bounce >= T) {
        verdict = "held";
        frozen = over;
      }
    }
    if (verdict === "held" && i > touch && beyond >= T) {
      out.laterBroke = true;
      out.laterBrokeAt = t[i];
      break;
    }
  }
  const rc = dataEnd >= rend;
  if (verdict == null) verdict = rc ? "stalled" : "testing";
  out.status = verdict;
  out.overshoot = r4(Math.max(verdict === "held" ? (frozen ?? 0) : over, 0));
  out.bounce = r4(Math.max(bounce, 0));
  out.overshootPct = r3((out.overshoot / lo) * 100);
  out.bouncePct = r3((out.bounce / lo) * 100);
  out.reactionComplete = rc;
  return out;
}

/** The old `scoreLevel` without its memory: every call scored afresh. */
function oldScore(lv: CallLevel, at: number | null, cd: CandleDoc | null | undefined, inst: string): LevelOutcome | null {
  if (typeof lv.price !== "number" || lv.score === false || !cd || cd.line || !cd.t?.length || !cd.o || !cd.h || !cd.l || !at) return null;
  return oldScoreFresh(lv, at, cd, inst);
}

/* ------------------------------- generators ------------------------------- */
function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  const R = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return Object.assign(R, { int: (n: number) => Math.floor(R() * n), pick: <T>(a: readonly T[]): T => a[Math.floor(R() * a.length)] });
}
type Rng = ReturnType<typeof rng>;
const T0 = 1_800_000_000 - (1_800_000_000 % 86400);
const INSTS = ["ES", "BTC", "ZEC", "SOMETHING"] as const;

/** Bars on a coarse grid of prices, so a level sits exactly on a high, a low or a close often. */
function series(R: Rng, n: number, tf: number, shape: "regular" | "gaps" | "ragged" = "regular"): CandleDoc {
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const flat = R() < 0.1;
  let p = 100;
  let at = T0;
  for (let i = 0; i < n; i++) {
    const q = flat ? p : Math.max(60, Math.min(140, p + (R.int(9) - 4) * 0.5));
    t.push(at);
    o.push(p);
    c.push(q);
    h.push(Math.max(p, q) + R.int(3) * 0.5);
    l.push(Math.min(p, q) - R.int(3) * 0.5);
    p = q;
    if (shape === "regular") at += tf;
    else if (shape === "gaps") at += tf * (R() < 0.15 ? 2 + R.int(40) : 1);
    // Out of order, twice the same time, less than a bar apart, a fraction of a second.
    else at += R.pick([tf, tf, tf, 0, -tf, tf / 2, tf + 0.5, 3 * tf]);
  }
  return { instrument: "X", tf, t, o, h, l, c, updatedAt: (t[n - 1] ?? T0) + tf, fetchedAt: 0, src: "hyperliquid" };
}

interface Lv {
  lv: CallLevel;
  at: number;
  inst: string;
}
function levelFor(R: Rng, cd: CandleDoc): Lv {
  const n = cd.t.length;
  const first = cd.t[0] ?? T0;
  const last = cd.t[n - 1] ?? T0;
  const span = Math.max(last - first, cd.tf);
  const where = R.int(8);
  let at: number;
  if (where === 0) at = first - 1 - R.int(12 * 86400); // before the candles, up to past a swing window
  else if (where === 1) at = last + R.int(3) * cd.tf + R.int(2); // in or after the last bar
  else if (where === 2) at = cd.t[R.int(Math.max(n, 1))] ?? T0; // on a bar's open
  else if (where === 3) at = (cd.t[R.int(Math.max(n, 1))] ?? T0) + cd.tf; // on a bar's end
  else if (where === 4) at = last - R.int(DAY_W + 2 * cd.tf); // a window that ends about where the candles do
  else at = first + R.int(span) + R.int(2) * 0.5;
  const price = R() < 0.03 ? R.pick([0, -5, NaN]) : 80 + R.int(81) * 0.5;
  const lv: CallLevel = { price, kind: R.pick(["support", "resistance", "poc", "vah", "val", "box", "pivot", undefined]) };
  const zone = R.int(8);
  if (zone === 0) lv.priceHigh = price + 0.5 + R.int(6) * 0.5;
  else if (zone === 1) lv.priceHigh = R.pick([0, null, price, price - 1]);
  const hz = R.int(6);
  if (hz < 2) lv.horizon = "swing";
  else if (hz === 2) lv.horizon = R.pick(["day", "scalp", ""]);
  if (R() < 0.03) lv.score = false;
  if (R() < 0.02) lv.price = "the highs";
  return { lv, at: R() < 0.01 ? 0 : at, inst: R.pick(INSTS) };
}

/** What a page's candles go through between two readings: each gives a new document, the old one left as it was. */
function step(R: Rng, cd: CandleDoc, prev: CandleDoc | undefined): CandleDoc {
  const n = cd.t.length;
  const cols = () => ({ t: cd.t.slice(), o: cd.o!.slice(), h: cd.h!.slice(), l: cd.l!.slice(), c: cd.c.slice() });
  const lastT = cd.t[n - 1] ?? T0;
  switch (R.int(11)) {
    case 0: // the price moves in the forming bar
    case 1:
      return withLivePrice(cd, (cd.c[n - 1] ?? 100) + (R.int(13) - 6) * 0.5, lastT + R.int(cd.tf), prev);
    case 2: // the next bar opens
      return withLivePrice(cd, (cd.c[n - 1] ?? 100) + (R.int(9) - 4) * 0.5, lastT + cd.tf + R.int(cd.tf), prev);
    case 3: {
      // a price run: the last bars rewritten, one or two added
      const x = cols();
      for (let k = Math.max(0, n - 1 - R.int(3)); k < n; k++) {
        x.c[k] += (R.int(5) - 2) * 0.5;
        x.h[k] = Math.max(x.h[k], x.c[k]);
        x.l[k] = Math.min(x.l[k], x.c[k]);
      }
      for (let k = R.int(3); k > 0; k--) {
        const p = x.c[x.c.length - 1] ?? 100;
        const q = p + (R.int(9) - 4) * 0.5;
        x.t.push((x.t[x.t.length - 1] ?? T0) + cd.tf);
        x.o.push(p);
        x.c.push(q);
        x.h.push(Math.max(p, q) + 0.5);
        x.l.push(Math.min(p, q));
      }
      return { ...cd, ...x };
    }
    case 4: {
      // the oldest bars fall off the front
      const k = 1 + R.int(Math.max(1, Math.min(n, 30)));
      const x = cols();
      return { ...cd, t: x.t.slice(k), o: x.o.slice(k), h: x.h.slice(k), l: x.l.slice(k), c: x.c.slice(k) };
    }
    case 5: {
      // older candles filled in before the first
      const x = cols();
      for (let k = 1 + R.int(40); k > 0; k--) {
        const p = x.o[0] ?? 100;
        const q = p + (R.int(9) - 4) * 0.5;
        x.t.unshift((x.t[0] ?? T0) - cd.tf);
        x.o.unshift(q);
        x.c.unshift(p);
        x.h.unshift(Math.max(p, q) + 0.5);
        x.l.unshift(Math.min(p, q) - 0.5);
      }
      return { ...cd, ...x };
    }
    case 6: {
      // one bar anywhere rewritten: one column, or its time
      if (!n) return { ...cd };
      const x = cols();
      const k = R.int(n);
      const col = R.pick(["o", "h", "l", "c", "t"] as const);
      x[col][k] += col === "t" ? R.pick([1, -1, cd.tf]) : R.pick([0.5, -0.5, 5, -5]);
      return { ...cd, ...x };
    }
    case 7: // the same bars, another length of bar
      return { ...cd, tf: R.pick([300, 900, 3600]) };
    case 8: // the same bars in a new document
      return { ...cd, ...cols() };
    case 9: {
      // cut short
      const k = R.int(n + 1);
      const x = cols();
      return { ...cd, t: x.t.slice(0, k), o: x.o.slice(0, k), h: x.h.slice(0, k), l: x.l.slice(0, k), c: x.c.slice(0, k) };
    }
    default: // another market's bars under the same name
      return series(R, R.int(200), R.pick([300, 900, 3600, 86400]), R.pick(["regular", "regular", "gaps", "ragged"]));
  }
}

/* --------------------------------- the tests ------------------------------ */
describe("the level scoring says what it said before", () => {
  it("on generated levels and candles, each document scored for the first time", () => {
    const R = rng(11);
    let n = 0;
    const seen: Record<string, number> = {};
    for (let s = 0; s < 400; s++) {
      const cd = series(R, R.pick([0, 1, 2, 3, 20, 97, 150, 400]), R.pick([300, 900, 900, 3600, 86400]), R.pick(["regular", "regular", "gaps", "ragged"]));
      for (let k = 0; k < 40; k++) {
        const { lv, at, inst } = levelFor(R, cd);
        const want = oldScore(lv, at, cd, inst);
        expect(scoreLevel(lv, at, cd, inst)).toStrictEqual(want);
        // And again, from what is remembered.
        expect(scoreLevel(lv, at, cd, inst)).toStrictEqual(want);
        seen[want?.status ?? "none"] = (seen[want?.status ?? "none"] ?? 0) + 1;
        n++;
      }
    }
    expect(n).toBe(16000);
    // The generator reaches every outcome there is.
    for (const k of ["waiting", "not_reached", "held", "broke", "stalled", "testing", "none"]) expect(seen[k] ?? 0, k).toBeGreaterThan(50);
  });

  it("through the changes a page's candles go through, one after another under the same names", () => {
    const R = rng(23);
    let n = 0;
    let kept = 0;
    for (let s = 0; s < 250; s++) {
      let cd = series(R, R.pick([1, 30, 97, 150, 300]), R.pick([900, 900, 900, 300, 3600]), R.pick(["regular", "regular", "regular", "gaps", "ragged"]));
      const levels = Array.from({ length: 30 }, () => levelFor(R, cd));
      const docs: CandleDoc[] = [cd];
      const last = new Map<Lv, LevelOutcome | null>();
      for (let k = 0; k < 14; k++) {
        // Mostly the newest document; now and then one from before, as a page still drawing its last reading.
        const use = R() < 0.2 ? R.pick(docs) : cd;
        const frozen = JSON.stringify(use);
        for (const L of R() < 0.5 ? levels : levels.slice().reverse()) {
          if (R() < 0.15) continue;
          const got = scoreLevel(L.lv, L.at, use, L.inst);
          expect(got).toStrictEqual(oldScore(L.lv, L.at, use, L.inst));
          if (got && got === last.get(L)) kept++;
          last.set(L, got);
          n++;
        }
        // Scoring never writes to the candles.
        expect(JSON.stringify(use)).toBe(frozen);
        const next = step(R, cd, docs[docs.length - 2]);
        if (next !== cd) docs.push(next);
        cd = next;
        // A level given since.
        if (R() < 0.3) levels[R.int(levels.length)] = levelFor(R, cd);
      }
    }
    expect(n).toBeGreaterThan(80_000);
    // The memory is in use: thousands of outcomes were answered from an earlier document's.
    expect(kept).toBeGreaterThan(5000);
  });
});

describe("what is kept of a level's outcome from one reading of the candles to the next", () => {
  const AT = T0 + 40 * 900;
  /** Two days of quarter-hours at 4,950, with a visit to 5,000 two hours after the level was given. */
  const base = (): CandleDoc => {
    const n = 200;
    const c = Array.from({ length: n }, (_, i) => (i >= 48 && i < 52 ? 5001 : 4950));
    const t = c.map((_, i) => T0 + i * 900);
    const o = c.map((x, i) => (i ? c[i - 1] : x));
    return { instrument: "ES", tf: 900, t, o, h: c.map((x, i) => Math.max(x, o[i]) + 1), l: c.map((x, i) => Math.min(x, o[i]) - 1), c, updatedAt: t[n - 1] + 900, fetchedAt: 0, src: "hyperliquid" };
  };
  const touched: CallLevel = { price: 5000 };
  const never: CallLevel = { price: 5100 };
  const open: CallLevel = { price: 4000, horizon: "swing" };
  const iso = new Date(AT * 1000).toISOString();

  it("a tick that moves only the forming bar re-scores nothing settled, and still moves what is open", () => {
    const cd = base();
    const a = scoreLevel(touched, AT, cd, "ES");
    const b = scoreLevel(never, AT, cd, "ES");
    const w = scoreLevel(open, AT, cd, "ES");
    expect(a).toMatchObject({ status: "held" });
    expect(b).toMatchObject({ status: "not_reached" });
    expect(w).toMatchObject({ status: "waiting", closest: 949 });
    const tick = withLivePrice(cd, 4900, cd.t[199] + 60);
    expect(tick).not.toBe(cd);
    expect(scoreLevel(touched, AT, tick, "ES")).toBe(a);
    expect(scoreLevel(never, AT, tick, "ES")).toBe(b);
    expect(scoreLevel(open, AT, tick, "ES")).toStrictEqual({ ...w, closest: 900 });
    const bar = withLivePrice(tick, 4890, cd.t[199] + 900 + 60, tick);
    expect(bar.t.length).toBe(201);
    expect(scoreLevel(touched, AT, bar, "ES")).toBe(a);
    expect(scoreLevel(open, AT, bar, "ES")).toStrictEqual(oldScore(open, AT, bar, "ES"));
    // Through the page's own reading, with the time as it is written on the call.
    expect(levelOutcome(touched, "ES", iso, { ES: bar })).toBe(a);
  });

  it("older candles filled in before the first bar are scored again", () => {
    const cd = base();
    const early = AT - 60 * 900; // given before the first bar: read from the first bar there is
    const was = scoreLevel(never, early, cd, "ES");
    expect(was).toMatchObject({ status: "not_reached", refPrice: 4950 });
    const filled: CandleDoc = { ...cd, t: [T0 - 900, ...cd.t], o: [4800, ...cd.o!], h: [5200, ...cd.h!], l: [4790, ...cd.l!], c: [4950, ...cd.c] };
    const now = scoreLevel(never, early, filled, "ES");
    expect(now).toStrictEqual(oldScore(never, early, filled, "ES"));
    expect(now).toMatchObject({ refPrice: 4800, touchedAt: T0 - 900 });
    // And the first document still reads as it did.
    expect(scoreLevel(never, early, cd, "ES")).toStrictEqual(was);
  });

  it("a bar rewritten inside a settled level's window changes its outcome; one after it does not", () => {
    const cd = base();
    const a = scoreLevel(never, AT, cd, "ES");
    expect(a).toMatchObject({ status: "not_reached" });
    const after: CandleDoc = { ...cd, h: cd.h!.map((x, i) => (i === 190 ? 5200 : x)) };
    expect(scoreLevel(never, AT, after, "ES")).toBe(a);
    const inside: CandleDoc = { ...cd, h: cd.h!.map((x, i) => (i === 60 ? 5200 : x)) };
    const b = scoreLevel(never, AT, inside, "ES");
    expect(b).toStrictEqual(oldScore(never, AT, inside, "ES"));
    expect(b).toMatchObject({ status: "broke", touchedAt: T0 + 60 * 900 });
    // Back on the bars as they were, it reads as it did.
    expect(scoreLevel(never, AT, { ...cd }, "ES")).toStrictEqual(a);
  });

  it("the oldest bar dropping off the front, a change of bar length and another market's bars are scored again", () => {
    const cd = base();
    scoreLevel(touched, AT, cd, "ES");
    for (const next of [
      { ...cd, t: cd.t.slice(1), o: cd.o!.slice(1), h: cd.h!.slice(1), l: cd.l!.slice(1), c: cd.c.slice(1) },
      { ...cd, tf: 300 },
      { ...cd, c: cd.c.map((x) => x + 60), o: cd.o!.map((x) => x + 60), h: cd.h!.map((x) => x + 60), l: cd.l!.map((x) => x + 60) },
    ] as CandleDoc[])
      for (const lv of [touched, never, open]) expect(scoreLevel(lv, AT, next, "ES")).toStrictEqual(oldScore(lv, AT, next, "ES"));
  });

  it("is not misled by a document changed in place after it was read", () => {
    const cd = base();
    const a = scoreLevel(never, AT, cd, "ES");
    cd.h![60] = 5200; // nothing in the app does this; the next document must be read from its own bars all the same
    const next = { ...cd, h: cd.h!.slice() };
    expect(scoreLevel(never, AT, next, "ES")).toStrictEqual(oldScore(never, AT, next, "ES"));
    expect(scoreLevel(never, AT, next, "ES")).not.toStrictEqual(a);
  });

  it("keeps nothing from bars that are not a full bar apart and in order", () => {
    const cd = base();
    const ragged: CandleDoc = { ...cd, t: cd.t.map((x, i) => (i === 150 ? x - 1800 : x)) };
    const a = scoreLevel(touched, AT, ragged, "ES");
    expect(a).toStrictEqual(oldScore(touched, AT, ragged, "ES"));
    const again = { ...ragged };
    const b = scoreLevel(touched, AT, again, "ES");
    expect(b).toStrictEqual(a);
    expect(b).not.toBe(a);
  });

  it("knows every instrument's own threshold apart on the same bars", () => {
    const cd = base();
    for (const inst of Object.keys(LEVEL_THRESH).concat("OTHER")) expect(scoreLevel(touched, AT, cd, inst)).toStrictEqual(oldScore(touched, AT, cd, inst));
  });
});
