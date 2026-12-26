import { describe, expect, it } from "vitest";
import { priceOrNull, quickDraft, quickEntry, quickPreview, sideOf, unitFor, type QuickContext, type QuickInput } from "../shared/quick-entry";

const typed = (over: Partial<QuickInput> = {}): QuickInput => ({ symbol: "sol", direction: "long", directionPicked: false, entry: "100", stop: "95", target: "110", size: "500", unit: null, entryType: null, ...over });
const ctx = (over: Partial<QuickContext> = {}): QuickContext => ({ gateRequired: false, tiltGuarded: false, remembered: null, styleId: 1, account: "Main", source: null, now: "2026-12-02T10:00:00.000Z", ...over });

describe("the unit a symbol is sized in", () => {
  it("is contracts for a listed contract, and cannot be changed", () => {
    const u = unitFor("MNQ", null);
    expect(u).toMatchObject({ unit: "base", fixed: true, needsContractSize: false });
    expect(u.label("base")).toBe("contracts");
  });
  it("is dollars for an unlisted ticker, with the coin one click away", () => {
    const u = unitFor("SOLUSDT", null);
    expect(u).toMatchObject({ unit: "quote", fixed: false, needsContractSize: false });
    expect(u.label("quote")).toBe("USD");
    expect(u.label("base")).toBe("SOL");
  });
  it("is a contract whose size has to be told when it is written or remembered as one", () => {
    expect(unitFor("XYZH6", null).needsContractSize).toBe(true);
    expect(unitFor("NANO", 0.1).needsContractSize).toBe(true);
    // Logged before as a plain coin: nothing to tell.
    expect(unitFor("SOL", 1).needsContractSize).toBe(false);
  });
});

describe("the entry bar's answer", () => {
  it("saves the common trade, in dollars, as an open plan trade with no gate claimed", () => {
    const a = quickEntry(typed(), ctx());
    expect(a.kind).toBe("save");
    if (a.kind !== "save") return;
    expect(a.trade).toMatchObject({ symbol: "SOL", direction: "long", size: 500, sizeUnit: "quote", entryPrice: 100, initialStop: 95, initialTarget: 110, status: "open", tilt: false, gate: null, styleId: 1, account: "Main", entryTime: "2026-12-02T10:00:00.000Z" });
  });
  it("sizes in the coin when that is what was picked, and never lets a pick change a contract's unit", () => {
    const coin = quickEntry(typed({ unit: "base", size: "0.2" }), ctx());
    expect(coin.kind === "save" && coin.trade.sizeUnit).toBe("base");
    const fut = quickEntry(typed({ symbol: "MNQ", unit: "quote", entry: "20000", stop: "19950", target: "20100", size: "2" }), ctx());
    expect(fut.kind === "save" && fut.trade.sizeUnit).toBe("base");
  });
  it("reads the side off the levels until one is pressed, and says so when the pressed one disagrees", () => {
    expect(sideOf(typed({ stop: "105", target: "90" }))).toBe("short");
    const a = quickEntry(typed({ stop: "105", target: "90" }), ctx());
    expect(a.kind === "save" && a.trade.direction).toBe("short");
    const b = quickEntry(typed({ stop: "105", target: "90", direction: "long", directionPicked: true }), ctx());
    expect(b.kind).toBe("fix");
  });
  it("refuses three prices that do not describe a trade, and a level at zero", () => {
    expect(quickEntry(typed({ stop: "95", target: "90" }), ctx()).kind).toBe("fix");
    expect(quickEntry(typed({ stop: "0" }), ctx()).kind).toBe("fix");
    expect(quickEntry(typed({ entry: "" }), ctx()).kind).toBe("fix");
    expect(quickEntry(typed({ size: "" }), ctx()).kind).toBe("fix");
    expect(quickEntry(typed({ symbol: " " }), ctx()).kind).toBe("fix");
  });
  it("leaves an empty target empty: the server fills it at 1R", () => {
    const a = quickEntry(typed({ target: "" }), ctx());
    expect(a.kind === "save" && a.trade.initialTarget).toBeNull();
  });
  it("hands over to the full form rather than skip the gate, the tilt guard, a contract's size or a missing stop", () => {
    expect(quickEntry(typed(), ctx({ gateRequired: true })).kind).toBe("handoff");
    expect(quickEntry(typed(), ctx({ tiltGuarded: true })).kind).toBe("handoff");
    expect(quickEntry(typed({ symbol: "XYZH6" }), ctx()).kind).toBe("handoff");
    expect(quickEntry(typed({ stop: "" }), ctx()).kind).toBe("handoff");
  });
  it("checks what was typed before it hands over, so the full form is not opened on a typo", () => {
    expect(quickEntry(typed({ stop: "95", target: "90" }), ctx({ gateRequired: true })).kind).toBe("fix");
  });
});

describe("a level that is no number", () => {
  it("is said, never saved as a trade without one", () => {
    expect(quickEntry(typed({ target: "110..5" }), ctx())).toEqual({ kind: "fix", message: "The target is not a number." });
    expect(quickEntry(typed({ stop: "95,5," }), ctx())).toEqual({ kind: "fix", message: "The stop is not a number." });
  });
});

describe("what the bar shows and hands on", () => {
  it("reads reward in R of the stop distance", () => {
    expect(quickPreview({ entry: "100", stop: "95", target: "110" })?.rr).toBeCloseTo(2);
    expect(quickPreview({ entry: "100", stop: "95", target: "" })?.rr).toBeNull();
    expect(quickPreview({ entry: "100", stop: "", target: "110" })).toBeNull();
  });
  it("treats an empty box as no price, and reads a comma as a thousands mark", () => {
    expect(priceOrNull("")).toBeNull();
    expect(priceOrNull("97,240")).toBe(97240);
    expect(priceOrNull("97,24")).toBe(97.24);
    expect(priceOrNull("1e-7")).toBe(1e-7);
    expect(priceOrNull("abc")).toBeNull();
  });
  it("hands the full form what was typed, the unit included", () => {
    const d = JSON.parse(quickDraft(typed({ unit: "base", size: "0.2", entryType: "limit" }), { remembered: null, source: "Severin" }, "2026-12-02T11:00"));
    expect(d.form).toMatchObject({ symbol: "SOL", direction: "long", size: "0.2", entryPrice: "100", initialStop: "95", initialTarget: "110", entryTime: "2026-12-02T11:00" });
    expect(d).toMatchObject({ sizeUnit: "base", lifecycle: "open", gate: null, entryType: "limit", source: "Severin" });
  });
});
