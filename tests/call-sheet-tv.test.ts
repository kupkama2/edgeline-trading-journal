import { describe, expect, it } from "vitest";
import { tvLabel, tvLevelLine, tvPaste, tvPrice, tvTag, tvTradeLine } from "../shared/call-sheet-tv";
import type { BoardLevel, CoachTrade } from "../shared/call-sheet-view";

const lv = (x: Partial<BoardLevel>): BoardLevel => ({ src: "c-one", lvStale: false, lvDate: "2026-12-08", ...x }) as BoardLevel;
const tags: Record<string, string> = { "c-one": "ONE", "c-two": "TWO", "c-three": "Charlie" };
const tagOf = (s: string) => tags[s] ?? s;

describe("Copy for TradingView", () => {
  it("writes prices as plain digits", () => {
    expect(tvPrice(7466.750000001)).toBe("7466.75");
    expect(tvPrice(98000)).toBe("98000");
    expect(tvPrice(0.000123)).toBe("0.000123");
  });

  it("makes coach tags short letters and digits", () => {
    expect(tvTag("Charlie")).toBe("CHARL");
    expect(tvTag("one")).toBe("ONE");
    expect(tvTag("C.B.S")).toBe("CBS");
  });

  it("keeps labels from breaking an item or being read as tags", () => {
    expect(tvLabel("VAH; then [box] @here / ! ?")).toBe("VAH then box here");
    expect(tvLabel("# weekly\nPOC")).toBe("weekly POC");
    expect(tvLabel(undefined)).toBe("");
  });

  it("writes a level with its kind, box, unsure and scalp marks", () => {
    expect(tvLevelLine(lv({ price: 7466.75, label: "wVAH", kind: "resistance" }), "ONE")).toBe("7466.75 wVAH @ONE /r");
    expect(tvLevelLine(lv({ price: 7440, priceHigh: 7432, label: "Two box", kind: "support" }), "TWO")).toBe("7432-7440 Two box @TWO /s !");
    expect(tvLevelLine(lv({ price: 7415, label: "POC", confidence: "check", horizon: "scalp" }), "")).toBe("7415 POC ? ~");
    expect(tvLevelLine(lv({ price: 7400, label: "Box low", kind: "pivot" }), "ONE")).toBe("7400 Box low @ONE !");
    expect(tvLevelLine(lv({ price: null, label: "No price" }), "ONE")).toBeNull();
    expect(tvLevelLine(lv({ price: 7420, label: "Guess", inferred: true }), "ONE")).toBe("7420 Guess @ONE ?");
  });

  it("writes open and planned trades with all three prices as position lines", () => {
    const t = (x: Partial<CoachTrade>): CoachTrade => ({ id: "t", source: "c-one", instrument: "ES", status: "open", entry: 7400, stop: 7380, target: 7480, ...x });
    expect(tvTradeLine(t({ side: "long" }), "ONE")).toBe("long 7400 sl 7380 tp 7480 @ONE");
    expect(tvTradeLine(t({ side: "short", entry: 7480, stop: 7500, target: 7400, status: "planned" }), "ONE")).toBe("short 7480 sl 7500 tp 7400 @ONE planned");
    expect(tvTradeLine(t({ side: undefined, entry: 7480, stop: 7500, target: 7400 }), "ONE")).toMatch(/^short /);
    expect(tvTradeLine(t({ status: "win" }), "ONE")).toBeNull();
    expect(tvTradeLine(t({ stop: null }), "ONE")).toBeNull();
  });

  it("puts one symbol's levels highest first under its symbol line, then the trades", () => {
    const p = tvPaste({
      symbol: "ES",
      title: "Coach One, Coach Two",
      levels: [lv({ price: 7400, label: "S1", kind: "support" }), lv({ src: "c-two", price: 7500, label: "R1", kind: "resistance" }), lv({ price: null, label: "x" })],
      trades: [{ id: "t", source: "c-three", instrument: "ES", status: "open", side: "long", entry: 7410, stop: 7390, target: 7470 }],
      tagOf,
    });
    expect(p.text).toBe(["# Edgeline levels v1 · Coach One, Coach Two", "[ES]", "7500 R1 @TWO /r", "7400 S1 @ONE /s", "long 7410 sl 7390 tp 7470 @CHARL"].join("\n"));
    expect(p.levels).toBe(2);
    expect(p.trades).toBe(1);
  });
});
