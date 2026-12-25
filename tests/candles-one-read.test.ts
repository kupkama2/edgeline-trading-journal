import { beforeEach, describe, expect, it, vi } from "vitest";

/** The candle queries sent, and a way to do something after one is answered and before the store has the answer. */
const db = vi.hoisted(() => ({ asked: [] as string[], onBulk: null as null | (() => Promise<unknown>) }));
vi.mock("../server/db", async (original) => {
  const real = await original<typeof import("../server/db")>();
  const sql = new Proxy(real.sql, {
    apply(target, self, args) {
      const query = Reflect.apply(target as any, self, args);
      const text = Array.isArray(args[0]?.raw) ? args[0].join("?") : "";
      if (!/^\s*SELECT.*FROM call_sheet_docs/.test(text)) return query;
      db.asked.push(text);
      const then = db.onBulk;
      if (!then || !/body.* IN /.test(text)) return query;
      db.onBulk = null;
      return query.then(async (rows: unknown) => (await then(), rows));
    },
  });
  return { ...real, sql };
});

describe.skipIf(!process.env.DATABASE_URL)("every symbol's candles in one read", () => {
  const AT = "2026-01-01T00:00:00.000Z";
  const body = (c: number) => JSON.stringify({ t: [1], c: [c] });
  // Straight into the database: what a process that has just started has not kept.
  const row = async (id: string, text: string) => {
    const { sql } = await import("../server/db");
    await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('candles', ${id}, ${text}, 1, ${AT})
      ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body`;
  };
  const store = async () => (await import("../server/storage")).callSheetStore;
  const page = async () => {
    const express = (await import("express")).default;
    const { registerCallSheetRoutes } = await import("../server/call-sheet-api");
    const app = express();
    app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/candles`;
    const ask = async () => {
      const r = await fetch(url);
      return { text: await r.text(), gen: Number(/"cc-(\d+)-/.exec(r.headers.get("etag")!)![1]) };
    };
    return { ask, close: () => server.close() };
  };

  beforeEach(async () => {
    const { initSchema } = await import("../server/storage");
    await initSchema();
    await (await store()).clear();
    for (const [i, id] of ["SOL", "BTC", "1INCH", "ETH", "7", "BTC@1h"].entries()) await row(id, body(i));
    db.asked.length = 0;
    db.onBulk = null;
  });

  it("answers as one by one does, in two queries, shared by pages that ask at once", async () => {
    const s = await store();
    const { ask, close } = await page();
    try {
      const [a, b] = await Promise.all([ask(), ask()]);
      expect(db.asked.length).toBe(2);
      expect(b.text).toBe(a.text);
      const out: Record<string, unknown> = {};
      for (const { id } of await s.ids("candles")) if (!id.includes("@")) out[id] = JSON.parse((await s.get("candles", id))!.body);
      expect(Object.keys(out).length).toBe(5);
      expect(a.text).toBe(`{"candles":${JSON.stringify(out)},"prices":null}`);
      // And kept: only the names were asked for just now.
      expect(db.asked.length).toBe(3);
    } finally {
      close();
    }
  });

  it("does not keep what it read while a write landed, nor pass it off as the newer state", async () => {
    const s = await store();
    const { callSheetGen } = await import("../server/storage");
    const { ask, close } = await page();
    try {
      const before = callSheetGen.candles;
      db.onBulk = async () => {
        await s.set("candles", "BTC", body(50), AT);
        await s.set("candles", "ETH", body(60), AT);
        await s.remove("candles", "SOL");
      };
      const during = await ask();
      expect(during.gen).toBe(before);
      expect(JSON.parse(during.text).candles.BTC.c).toEqual([50]);
      expect((await s.get("candles", "BTC"))!.body).toBe(body(50));
      expect(await s.get("candles", "SOL")).toBeNull();
      const after = await ask();
      expect(after.gen).toBe(before + 3);
      const { candles } = JSON.parse(after.text);
      expect([candles.BTC.c, candles.ETH.c, candles["7"].c, "SOL" in candles]).toEqual([[50], [60], [4], false]);
    } finally {
      close();
    }
  });

  it("leaves a document that is already kept, and reads only the others", async () => {
    const s = await store();
    await s.set("candles", "BTC", body(50), AT);
    await row("BTC", body(1));
    // ETH is read by someone else while this read is under way, and is the newer of the two.
    db.onBulk = async () => {
      await row("ETH", body(70));
      await s.get("candles", "ETH");
    };
    const got = await s.candleBodies(["BTC", "ETH", "SOL"]);
    expect([got.get("BTC"), got.get("ETH"), got.get("SOL")]).toEqual([body(50), body(70), body(0)]);
    db.asked.length = 0;
    expect((await s.get("candles", "BTC"))!.body).toBe(body(50));
    expect((await s.get("candles", "ETH"))!.body).toBe(body(70));
    expect(await s.candleBodies(["BTC", "ETH", "SOL"])).toEqual(got);
    expect(db.asked.length).toBe(0);
  });

  it("answers in full past the ceiling on what is kept, without letting go of what is", async () => {
    const s = await store();
    const big = JSON.stringify("x".repeat(9_000_000));
    for (const id of ["BTC", "ETH", "SOL"]) await row(id, big);
    const ids = ["BTC", "ETH", "SOL"];
    expect((await s.candleBodies(ids)).size).toBe(3);
    // Two fit and are still answered as they were read; the third is asked for again.
    for (const id of ids) await row(id, body(9));
    const again = await s.candleBodies(ids);
    expect(ids.filter((id) => again.get(id) === big).length).toBe(2);
    expect(ids.filter((id) => again.get(id) === body(9)).length).toBe(1);
  });
});
