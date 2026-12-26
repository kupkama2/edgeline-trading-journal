import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { waitingForTrade } from "../client/src/lib/trade-wait";

describe("a trade's page while the journal's list will not load", () => {
  it("waits while nothing is in hand yet", () => {
    expect(waitingForTrade({ hasTrade: false, listLoading: true, listed: false, singleLoading: false })).toBe(true);
    expect(waitingForTrade({ hasTrade: false, listLoading: false, listed: false, singleLoading: true })).toBe(true);
  });

  it("keeps a trade that is in hand on the screen while the list is retried", () => {
    // Read by its own id after the list failed: each retry of the list is "loading" again.
    expect(waitingForTrade({ hasTrade: true, listLoading: true, listed: false, singleLoading: false })).toBe(false);
    expect(waitingForTrade({ hasTrade: true, listLoading: false, listed: true, singleLoading: false })).toBe(false);
  });

  it("says gone or failed, not waiting, once both reads are over", () => {
    expect(waitingForTrade({ hasTrade: false, listLoading: false, listed: false, singleLoading: false })).toBe(false);
  });

  it("is what the trade's page asks", () => {
    const page = readFileSync("client/src/pages/trade-view.tsx", "utf-8");
    expect(page).toContain("waitingForTrade({ hasTrade: !!trade, listLoading: isLoading");
    expect(page).not.toMatch(/\) : isLoading \|\| \(!listed && single\.isLoading\) \?/);
  });
});
