import { describe, expect, it } from "vitest";
import { rankBrain } from "../server/chat";
import { sessionVwap } from "@shared/indicators";

const doc = (id: string, over: Partial<Parameters<typeof rankBrain>[0][number]> = {}) => ({ id, path: `kb/${id}.md`, title: id, coach: "Coach One", type: "note", topics: "", instruments: "", timeframes: "", summary: "", text: "", ...over });

describe("rankBrain", () => {
  it("puts files that name the words in their title or topics first, and leaves out the rules file", () => {
    const docs = [doc("LLM_CONTEXT", { text: "reclaim stop" }), doc("a", { text: "a reclaim and a stop" }), doc("b", { title: "Reclaim entries", topics: "reclaim; stop" }), doc("c", { text: "nothing here" })];
    expect(rankBrain(docs, "reclaim stop").map((d) => d.id)).toEqual(["b", "a"]);
  });
  it("narrows to one coach", () => {
    const docs = [doc("a", { title: "box", coach: "Coach One" }), doc("b", { title: "box", coach: "Coach Two" })];
    expect(rankBrain(docs, "box", "two").map((d) => d.id)).toEqual(["b"]);
  });
});

describe("sessionVwap periods", () => {
  const H = 3_600_000;
  // Monday 7 Dec 2026 00:00 UTC, bars every 12 hours over two weeks.
  const mon = Date.UTC(2026, 11, 7);
  const bars = Array.from({ length: 28 }, (_, i) => ({ t: mon + i * 12 * H, o: 10 + i, h: 10 + i, l: 10 + i, c: 10 + i, v: 1 }));
  it("starts again each day by default", () => {
    const v = sessionVwap(bars);
    expect(v[2]).toBe(12);
  });
  it("starts again each Monday for the week", () => {
    const v = sessionVwap(bars, "week");
    expect(v[1]).toBe(10.5);
    expect(v[13]).toBeCloseTo(16.5);
    expect(v[14]).toBe(24);
  });
});
