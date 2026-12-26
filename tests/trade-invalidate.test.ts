import { QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { invalidateTrades } from "../client/src/lib/data";
import { queryClient, setTransport } from "../client/src/lib/queryClient";

/** The page's queries over a server that notes what it is asked. */
const watched = async (keys: { key: unknown[]; enabled?: boolean }[], failing: string[] = []) => {
  const asked: string[] = [];
  setTransport(async (url) => {
    asked.push(url);
    return failing.includes(url) ? new Response("no", { status: 500 }) : new Response(JSON.stringify({ url }), { status: 200 });
  });
  const stops = keys.map(({ key, enabled }) => new QueryObserver(queryClient, { queryKey: key, enabled }).subscribe(() => {}));
  await new Promise((r) => setTimeout(r, 20));
  asked.length = 0;
  return { asked, stop: () => stops.forEach((s) => s()) };
};

describe("the trades read again after a save", () => {
  afterEach(() => {
    queryClient.clear();
    setTransport((url, init) => fetch(url, init));
  });

  it("the trade its own page read by id is read again too, when the list will not load", async () => {
    const p = await watched([{ key: ["/api/trades"] }, { key: ["/api/trades/7"] }], ["/api/trades"]);
    await invalidateTrades();
    p.stop();
    expect(p.asked.sort()).toEqual(["/api/trades", "/api/trades/7"]);
  });

  it("costs nothing more where the list has the trade: the page's own read is switched off", async () => {
    const p = await watched([{ key: ["/api/trades"] }, { key: ["/api/trades/7"], enabled: false }]);
    await invalidateTrades();
    p.stop();
    expect(p.asked).toEqual(["/api/trades"]);
  });

  it("the screenshots as before, and never the candles", async () => {
    const p = await watched([{ key: ["/api/trades"] }, { key: ["/api/trades", 7, "images"] }, { key: ["/api/trades/7/candles"] }, { key: ["/api/trades/7/candles?interval=1h"] }, { key: ["/api/terminal/trades"] }]);
    await invalidateTrades();
    p.stop();
    expect(p.asked.sort()).toEqual(["/api/trades", "/api/trades/7/images"]);
  });
});
