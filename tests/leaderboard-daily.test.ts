import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "http";

const DAY = 24 * 3600_000;
let venue: Server;
let hits = 0;
let rows: { ethAddress: string; accountValue: string }[] = [];
let down = false;
const addr = (c: string) => "0x" + c.repeat(40);

describe("the leaderboard, read once a day", () => {
  let flow: typeof import("../server/flow");
  let candleStore: typeof import("../server/storage")["candleStore"];
  beforeAll(async () => {
    venue = createServer((req, res) => {
      hits++;
      if (down) {
        res.statusCode = 503;
        return res.end("{}");
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ leaderboardRows: rows }));
    });
    await new Promise<void>((r) => venue.listen(0, "127.0.0.1", r));
    process.env.HL_STATS_BASE = `http://127.0.0.1:${(venue.address() as any).port}`;
    const storage = await import("../server/storage");
    await storage.initSchema();
    candleStore = storage.candleStore;
    flow = await import("../server/flow");
  });
  afterAll(async () => {
    await new Promise<void>((r) => venue.close(() => r()));
  });

  it("downloads once, keeps the addresses a day in memory and in the table, and falls back on a day-old list when the download fails", async () => {
    const n = 7_001;
    const t0 = Date.now();
    rows = [
      { ethAddress: addr("a"), accountValue: "5" },
      { ethAddress: addr("b"), accountValue: "50" },
    ];
    expect(await flow.leaderAddresses(n, t0)).toEqual([addr("b"), addr("a")]);
    expect(hits).toBe(1);
    expect(await flow.leaderAddresses(n, t0 + DAY / 2)).toEqual([addr("b"), addr("a")]);
    expect(hits).toBe(1);
    // A restart: read back from the table, not downloaded.
    flow.forgetLeaders();
    expect(await flow.leaderAddresses(n, t0 + DAY / 2)).toEqual([addr("b"), addr("a")]);
    expect(hits).toBe(1);
    // A day on, the download fails: the day-old list stands.
    down = true;
    expect(await flow.leaderAddresses(n, t0 + 2 * DAY)).toEqual([addr("b"), addr("a")]);
    expect(hits).toBe(2);
    // A week on, it does not.
    await expect(flow.leaderAddresses(n, t0 + 8 * DAY)).rejects.toThrow(/HTTP 503/);
    down = false;
    rows = [{ ethAddress: addr("c"), accountValue: "1" }];
    expect(await flow.leaderAddresses(n, t0 + 8 * DAY)).toEqual([addr("c")]);
    await candleStore.prune(t0 + 30 * DAY);
  });

  it("never keeps an empty list", async () => {
    const n = 7_002;
    flow.forgetLeaders();
    rows = [];
    const before = hits;
    expect(await flow.leaderAddresses(n)).toEqual([]);
    expect(await flow.leaderAddresses(n)).toEqual([]);
    expect(hits).toBe(before + 2);
  });
});
