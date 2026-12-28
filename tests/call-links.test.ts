import { expect, it } from "vitest";
import { hasRow, linkWhy, recordHref } from "@/components/call-sheet/call-links";
import type { LinkState } from "@shared/call-audit";

it("links only to a trade its page shows, by an address the page reads back", () => {
  const all: LinkState[] = ["waiting", "order", "open", "closed", "unfilled", "skipped", "sent", "off", "none"];
  // The Propr page lists no order that never filled; the paper one lists every position.
  expect(all.filter((state) => hasRow("propr", { state }))).toEqual(["waiting", "order", "open", "closed"]);
  expect(all.filter((state) => hasRow("pilot", { state }))).toEqual(["waiting", "open", "closed", "unfilled"]);
  expect(hasRow("propr", undefined)).toBe(false);
  for (const id of ["2026-02-01-demo-abc-1", "lv:limit:demo:ABC:2026-02-01:99.5"]) {
    const arg = recordHref("propr", id).match(/^#\/calls\/propr\/([^/]+)$/)![1];
    expect(decodeURIComponent(arg)).toBe(`trade:${id}`);
  }
});
it("says what a paper trade waits for: its condition until that is met, then its entry", () => {
  const t = { id: "a", source: "demo", instrument: "ABC", side: "long", status: "planned", entry: 100, stop: 90, firstPrice: 95, firstDir: "below" } as never;
  expect(linkWhy("pilot", { state: "waiting", cond: true }, t)).toBe("first below 95");
  expect(linkWhy("pilot", { state: "waiting" }, t)).toBe("price at 100");
  expect(linkWhy("propr", { state: "waiting", why: "2.0% from entry" }, t)).toBe("2.0% from entry");
});
