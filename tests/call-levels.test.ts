import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CallLevels } from "../client/src/components/call-sheet/call-levels";
import { fmtCallPrice, type CoachTrade } from "../shared/call-sheet-view";

const trade: CoachTrade = { id: "demo", source: "demo", instrument: "BTC", side: "long", status: "open", entry: 100 };
const price = (value: number) => fmtCallPrice(value, "BTC");
const show = (patch: Partial<CoachTrade>, props: Omit<Parameters<typeof CallLevels>[0], "trade"> = {}) =>
  renderToStaticMarkup(createElement(CallLevels, { ...props, trade: { ...trade, ...patch } })).replace(/<[^>]+>/g, " ");

describe("call sheet prices", () => {
  it("shows a planned range and trigger without presenting a fill", () => {
    const text = show({ status: "planned", entryZone: [105, 95], triggerPrice: 106, triggerDir: "above" });
    expect(text).toContain(`${price(95)}–${price(105)}`);
    expect(text).toContain(`above ${price(106)}`);
    expect(text).not.toContain("Last price");
  });

  it("keeps the first stop and later targets visible, marking inferred levels", () => {
    const text = show({ stopInitial: 90, stop: 98, target: 110, targets: [110, 125], inferred: ["target"] });
    expect(text).toContain(`Initial ${price(90)}`);
    expect(text).toContain(price(98));
    expect(text).toContain(`${price(110)} / ${price(125)}`);
    expect(text).toContain("Inferred");
  });

  it("distinguishes an account fill from the call and leaves missing prices empty", () => {
    const text = show({}, { ours: { from: 1, entry: 102 }, last: 107 });
    expect(text).toContain(price(100));
    expect(text).toContain(`Fill ${price(102)}`);
    expect(text).toContain(price(107));
    expect(text).toContain("Stop —");
    expect(text).not.toMatch(/NaN|undefined/);
  });

  it("uses the exit for a finished call, even if a later price is available", () => {
    const text = show({ status: "closed", exit: 112 }, { last: 130 });
    expect(text).toContain(price(112));
    expect(text).not.toContain(price(130));
  });
});
