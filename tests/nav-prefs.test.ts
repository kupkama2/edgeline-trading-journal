import { describe, expect, it } from "vitest";
import { activeHref, activePin, focusPins, focusPlaces, mainPlaces, moveItem, orderedGroups, pinPlace, placesFor } from "../client/src/components/v3/nav";

const owner = { admin: true } as never;

describe("the top bar", () => {
  it("has the screener for the owner by default, and follows what the reader pinned", () => {
    expect(mainPlaces(owner).map((p) => p.href)).toEqual(["/", "/calls", "/portfolio", "/screener"]);
    expect(mainPlaces(owner, { top: ["/screener", "/"] }).map((p) => p.href)).toEqual(["/screener", "/"]);
    // A place the reader can no longer open drops out.
    expect(mainPlaces({} as never, { top: ["/portfolio", "/"] }).map((p) => p.href)).toEqual(["/"]);
  });
  it("pins, unpins and moves", () => {
    expect(pinPlace(["/", "/calls"], "/stats", true)).toEqual(["/", "/calls", "/stats"]);
    expect(pinPlace(["/", "/calls"], "/stats", true, 0)).toEqual(["/stats", "/", "/calls"]);
    expect(pinPlace(["/", "/calls"], "/calls", false)).toEqual(["/"]);
    expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  });
});

describe("the sidebar order", () => {
  it("puts places in the reader's order inside their groups; unmoved ones keep their spot", () => {
    const groups = placesFor(owner);
    const review = orderedGroups(groups, { order: ["/settings", "/stats"] }).find((g) => g.name === "Review");
    expect(review?.places.map((p) => p.href)).toEqual(["/settings", "/stats", "/review"]);
    expect(orderedGroups(groups, {})).toBe(groups);
  });
});

describe("V5 trading navigation", () => {
  it("keeps the owner's chart, discovery and tracking pages one click away", () => {
    const groups = focusPlaces({ user: null, provider: "local", admin: true, terminal: true });
    expect(groups[0].places.map((p) => p.href)).toEqual([
      "/", "/terminal", "/screener", "/calls/desk", "/calls/accounts", "/calls/pilot", "/calls/propr", "/calls/hyperliquid",
    ]);
    expect(focusPins(groups, { top: ["/journal", "/calls/propr", "/journal", "/missing"] }).map((p) => p.href)).toEqual(["/journal", "/calls/propr"]);
    expect(focusPins(groups, { top: [] })).toEqual([]);
    const places = groups.flatMap((g) => g.places);
    expect(places.some((p) => p.href === "/today")).toBe(true);
    expect(new Set(places.map((p) => p.key)).size).toBe(places.length);
  });

  it("respects the terminal flag and leaves demo navigation alone", () => {
    expect(focusPlaces(owner)[0].places.some((p) => p.href === "/terminal")).toBe(false);
    const demo = { user: null, provider: "local", demo: true } as const;
    expect(focusPlaces(demo)).toEqual(placesFor(demo));
  });
});
describe("active navigation", () => {
  it("uses the nearest pinned page once, even with duplicate or nested pins", () => {
    const pins = mainPlaces(owner, { top: ["/portfolio", "/portfolio/vaults", "/portfolio"] });
    expect(pins).toHaveLength(2);
    expect(activePin(pins, "/portfolio/vaults")).toBe("/portfolio/vaults");
    expect(activePin(pins, "/portfolio/following")).toBe("/portfolio");
    expect(activePin(pins, "/portfolios")).toBeNull();
  });
  it("resolves aliases without highlighting a hidden destination", () => {
    const allowed = { user: null, provider: "local", admin: true, terminal: true } as const;
    expect(activeHref(placesFor(allowed), "/today")).toBe("/");
    expect(activeHref(focusPlaces(allowed), "/today")).toBe("/today");
    expect(activeHref(placesFor(allowed), "/continuations")).toBe("/terminal");
    expect(activeHref(placesFor(owner), "/continuations")).toBeNull();
  });
});
