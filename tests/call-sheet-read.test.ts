import { describe, expect, it } from "vitest";
import { asWatch, readCall } from "../shared/call-sheet-read";

// Made-up coach and prices: nothing here is anyone real.
describe("a call read top down", () => {
  it("pulls the conditional lines out of the bias and puts them first", () => {
    const r = readCall(
      [
        "Context: Daily OTF up, weekly down.",
        "Options: call resistance 50,000.",
        "Bias: RISK-OFF / BEARISH HTF. Above $48,300: recovery towards $49,950. Below $45,800: opens $42,700, then a new low.",
        "Remarks: inside day.",
        "Live stream 8 Dec (transcript to 00:15:00): same plan.",
      ],
      "BTC DAILY TRADING PLAN, boxes stored as drawn.",
    );
    expect(r.watch).toEqual(["Above $48,300 → recovery towards $49,950", "Below $45,800 → opens $42,700, then a new low"]);
    expect(r.bias).toBe("RISK-OFF / BEARISH HTF.");
    expect(r.plan).toEqual([]);
    expect(r.context).toHaveLength(4);
    expect(r.intro).toMatch(/^BTC DAILY/);
  });

  it("keeps plain plan steps as the plan, and a whole conditional step as a watch line", () => {
    const r = readCall(["Long the 6,850 retest, stop 6,830.", "If ES reclaims 6,900 then 6,950 is next."], null);
    expect(r.watch).toEqual(["If ES reclaims 6,900 then 6,950 is next"]);
    expect(r.plan).toEqual(["Long the 6,850 retest, stop 6,830."]);
  });

  it("leads with the scan's own conclusion, whatever its form, before any condition pulled from the notes", () => {
    const r = readCall(["Bias: bullish. Above $48,300: recovery towards $49,950."], null, "Waiting for a sweep of 47,200 to go long");
    expect(r.watch).toEqual(["Waiting for a sweep of 47,200 to go long", "Above $48,300 → recovery towards $49,950"]);
  });

  it("needs a price and a destination to call a sentence a condition", () => {
    expect(asWatch("Above all, be patient.")).toBeNull();
    expect(asWatch("Below 1.0850 = 1.0790")).toBe("Below 1.0850 → 1.0790");
  });
});
