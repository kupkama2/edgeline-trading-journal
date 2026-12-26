import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The page's candles answer is every symbol's document in one object. The documents are kept as text and the answer
 * is text: it is made by joining them, not by reading each into numbers and writing the same text out again (139 ms
 * of every 139 on a test copy with 180 symbols, and the server answers nobody meanwhile).
 */
describe.skipIf(!process.env.DATABASE_URL)("the candles answer, joined from the stored texts", () => {
  const AT = "2026-01-01T00:00:00.000Z";
  const doc = (c: number) => ({ instrument: "X", tf: 900, t: [900, 1800, 2700], o: [1, 1.5, 2], h: [2, 2.5, 3], l: [0.5, 1, 1.5], c: [1.5, 2, c] });
  const row = async (id: string, text: string) => {
    const { sql } = await import("../server/db");
    await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('candles', ${id}, ${text}, 1, ${AT})
      ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body, version = call_sheet_docs.version + 1`;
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
    return { ask: async () => (await fetch(url)).text(), close: () => server.close() };
  };
  /** As the answer was made before: every document read, and the whole written out. */
  const asBefore = (docs: Record<string, string>) => {
    const out: Record<string, unknown> = {};
    for (const id of Object.keys(docs).sort()) {
      let v: unknown = {};
      try {
        const got = JSON.parse(docs[id]);
        if (got && typeof got === "object" && !Array.isArray(got)) v = got;
      } catch {
        /* the empty object */
      }
      out[id] = v;
    }
    return JSON.stringify(out);
  };
  const candlesOf = (answer: string) => answer.slice('{"candles":'.length, answer.lastIndexOf(',"prices":'));

  beforeEach(async () => {
    const { initSchema } = await import("../server/storage");
    await initSchema();
    await (await store()).clear();
  });
  afterEach(() => vi.restoreAllMocks());

  it("is the same text as before, for documents written by the server and for rows put in by hand", async () => {
    const s = await store();
    const docs: Record<string, string> = {
      BTC: JSON.stringify(doc(3)),
      ETH: JSON.stringify(doc(4)),
      "7": JSON.stringify(doc(5)),
      "42": JSON.stringify(doc(6)),
      "1INCH": JSON.stringify(doc(7)),
      // By hand: not JSON, not an object. Each was the empty object, and is.
      BROKEN: '{"t":[900,',
      LIST: "[1,2,3]",
      WORD: "null",
    };
    for (const [id, text] of Object.entries(docs)) await row(id, text);
    // One at another timeframe is not the page's.
    await row("BTC@1h", JSON.stringify(doc(9)));
    const { ask, close } = await page();
    try {
      expect(candlesOf(await ask())).toBe(asBefore(docs));
      // A write through the server, a new symbol and a removal: the next answer has them, the rest as they were.
      docs.BTC = JSON.stringify(doc(30));
      docs.SOL = JSON.stringify(doc(31));
      delete docs.ETH;
      await s.set("candles", "BTC", docs.BTC, AT);
      await s.set("candles", "SOL", docs.SOL, AT);
      await s.remove("candles", "ETH");
      const next = await ask();
      expect(candlesOf(next)).toBe(asBefore(docs));
      expect(JSON.parse(next).candles.BTC.c[2]).toBe(30);
      // A hand-made row mended by a write.
      docs.BROKEN = JSON.stringify(doc(32));
      await s.set("candles", "BROKEN", docs.BROKEN, AT);
      expect(candlesOf(await ask())).toBe(asBefore(docs));
    } finally {
      close();
    }
  });

  it("reads no document again to build the answer after a price run wrote them all", async () => {
    const s = await store();
    const ids = Array.from({ length: 40 }, (_, i) => `SYM${i}`);
    for (const id of ids) await s.set("candles", id, JSON.stringify(doc(1)), AT);
    const { ask, close } = await page();
    try {
      await ask();
      // The price run: every document written again, each read once there to see from which bar it changed.
      for (const [i, id] of ids.entries()) await s.set("candles", id, JSON.stringify(doc(2 + i)), AT);
      const read = vi.spyOn(JSON, "parse");
      const answer = await ask();
      const reads = read.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"instrument"')).length;
      read.mockRestore();
      expect(reads).toBe(0);
      expect(JSON.parse(answer).candles.SYM39.c[2]).toBe(41);
    } finally {
      close();
    }
  });

  it("a document read from the database is checked once, then trusted while it is kept", async () => {
    const ids = ["AAA", "BBB", "CCC"];
    for (const id of ids) await row(id, JSON.stringify(doc(1)));
    const s = await store();
    const read = vi.spyOn(JSON, "parse");
    const count = () => read.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"instrument"')).length;
    const first = await s.candleTexts(ids);
    expect(count()).toBe(3);
    const again = await s.candleTexts(ids);
    expect(count()).toBe(3);
    expect(Array.from(again)).toEqual(Array.from(first));
    expect(first.get("AAA")).toBe(JSON.stringify(doc(1)));
  });
});
