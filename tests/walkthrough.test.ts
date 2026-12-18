import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { TOUR_STEPS, asksForTour, countLabel, cutout, isLast, move, placeCaption, resume, skip, tourMemory, withoutTourFlag } from "../client/src/lib/walkthrough";

/** The walkthrough's model: its stops, moving between them, where the caption goes, and what is remembered. */
const SRC = path.resolve(import.meta.dirname, "..", "client", "src");
const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

describe("the walkthrough's stops", () => {
  it("is a short list of distinct stops, one sentence each, on pages a demo visitor can open", () => {
    expect(TOUR_STEPS.length).toBeGreaterThanOrEqual(6);
    expect(TOUR_STEPS.length).toBeLessThanOrEqual(9);
    expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length);
    expect(new Set(TOUR_STEPS.map((s) => s.target)).size).toBe(TOUR_STEPS.length);
    const app = fs.readFileSync(path.join(SRC, "App.tsx"), "utf8");
    for (const s of TOUR_STEPS) {
      expect(["/", "/stats", "/calendar", "/review", "/screener", "/paper"]).toContain(s.route);
      expect(app).toContain(`<Route path="${s.route}"`);
      expect(s.title.length).toBeLessThanOrEqual(24);
      expect(s.text.length).toBeLessThanOrEqual(100);
      expect(s.text.trim().endsWith(".")).toBe(true);
      expect(s.text.slice(0, -1)).not.toMatch(/[.!?]\s/);
    }
  });

  it("points every stop at an element the app draws", () => {
    const all = sources(SRC).map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const s of TOUR_STEPS) expect(all.includes(`data-tour="${s.target}"`) || all.includes(`tour="${s.target}"`) || all.includes(`? "${s.target}" : undefined`), s.target).toBe(true);
  });
});

describe("moving through it", () => {
  it("goes on and back and stops at both ends", () => {
    expect(move(0, 1, 8)).toBe(1);
    expect(move(3, -1, 8)).toBe(2);
    expect(move(0, -1, 8)).toBe(0);
    expect(move(7, 1, 8)).toBe(7);
    expect(isLast(7, 8)).toBe(true);
    expect(isLast(6, 8)).toBe(false);
    expect(countLabel(2, 8)).toBe("3/8");
  });

  it("passes over a stop whose element never appeared, the way it was going", () => {
    expect(skip(2, 1, 5, new Set([2]))).toBe(3);
    expect(skip(2, -1, 5, new Set([2]))).toBe(1);
    expect(skip(2, 1, 5, new Set([2, 3]))).toBe(4);
    // Nothing further on: the nearest one behind. Nothing anywhere: it ends.
    expect(skip(4, 1, 5, new Set([4]))).toBe(3);
    expect(skip(0, -1, 5, new Set([0]))).toBe(1);
    expect(skip(1, 1, 3, new Set([0, 1, 2]))).toBeNull();
    expect(skip(0, 1, 1, new Set([0]))).toBeNull();
  });

  it("starts where it was left, or at the top when that stop is gone", () => {
    expect(resume(TOUR_STEPS, TOUR_STEPS[3].id)).toBe(3);
    expect(resume(TOUR_STEPS, "no-such-stop")).toBe(0);
    expect(resume(TOUR_STEPS, null)).toBe(0);
    expect(resume(TOUR_STEPS, undefined)).toBe(0);
  });
});

describe("the address flag", () => {
  it("is ?tour=1 and nothing else, and comes off leaving the rest", () => {
    expect(asksForTour("?tour=1")).toBe(true);
    expect(asksForTour("?a=b&tour=1")).toBe(true);
    for (const s of ["", "?tour=0", "?tour", "?tours=1", "?tour=11"]) expect(asksForTour(s)).toBe(false);
    expect(withoutTourFlag("/", "?tour=1", "#/stats")).toBe("/#/stats");
    expect(withoutTourFlag("/", "?tour=1", "")).toBe("/");
    expect(withoutTourFlag("/", "?a=b&tour=1", "#/")).toBe("/?a=b#/");
  });
});

describe("where it is drawn", () => {
  const view = { width: 390, height: 800 };
  const card = { width: 320, height: 120 };

  it("lights the element with a little air, cut to the screen", () => {
    expect(cutout({ top: 100, left: 50, width: 200, height: 80 }, view)).toEqual({ top: 94, left: 44, width: 212, height: 92 });
    expect(cutout({ top: -300, left: 0, width: 390, height: 2000 }, view)).toEqual({ top: 0, left: 0, width: 390, height: 800 });
    expect(cutout({ top: 900, left: 0, width: 100, height: 50 }, view).height).toBe(0);
  });

  it("puts the caption under, over, or inside, and always wholly on screen", () => {
    expect(placeCaption({ top: 100, left: 16, width: 300, height: 100 }, card, view)).toEqual({ top: 210, left: 16, side: "below" });
    expect(placeCaption({ top: 600, left: 16, width: 300, height: 150 }, card, view)).toEqual({ top: 470, left: 16, side: "above" });
    expect(placeCaption({ top: 0, left: 0, width: 390, height: 800 }, card, view)).toEqual({ top: 672, left: 8, side: "inside" });
    // An element at the right edge of a phone: the card is pulled back in.
    expect(placeCaption({ top: 100, left: 300, width: 80, height: 40 }, card, view).left).toBe(62);
    for (const hole of [{ top: 0, left: 0, width: 10, height: 10 }, { top: 790, left: 380, width: 10, height: 10 }, { top: 300, left: -50, width: 900, height: 300 }]) {
      const at = placeCaption(hole, card, view);
      expect(at.top).toBeGreaterThanOrEqual(8);
      expect(at.top + card.height).toBeLessThanOrEqual(view.height - 8);
      expect(at.left).toBeGreaterThanOrEqual(8);
      expect(at.left + card.width).toBeLessThanOrEqual(view.width - 8);
    }
  });
});

describe("what is remembered", () => {
  it("keeps that it was seen and where it was left", () => {
    const kept = new Map<string, string>();
    const m = tourMemory(() => ({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) }));
    expect(m.seen()).toBe(false);
    expect(m.at()).toBeNull();
    m.setAt("answer");
    m.markSeen();
    expect(m.seen()).toBe(true);
    expect(m.at()).toBe("answer");
    m.setAt(null);
    expect(m.at()).toBeNull();
  });

  it("works in a browser that keeps nothing, or throws when asked", () => {
    const refuse = () => {
      throw new Error("blocked");
    };
    for (const store of [() => null, () => undefined, refuse, () => ({ getItem: refuse, setItem: refuse, removeItem: refuse })]) {
      const m = tourMemory(store as any);
      expect(() => (m.markSeen(), m.setAt("answer"), m.setAt(null))).not.toThrow();
      expect(m.seen()).toBe(false);
      expect(m.at()).toBeNull();
    }
  });
});
