import { describe, expect, it } from "vitest";
import { mergeSheet, type HeldSheet, type SheetDelta } from "../shared/sheet-delta";

/*
 * A change to one Call Sheet document brings an open tab that document, not the whole sheet. What the tab then holds
 * has to be exactly what reading the whole sheet would give, whatever happened in between: a level that is no longer
 * true on a chart costs money. Made-up coaches and prices throughout.
 */
const ids = (n: number, p = "t") => Array.from({ length: n }, (_, i) => ({ id: `${p}${String(i).padStart(3, "0")}`, v: 0 }));
const held = (): HeldSheet => ({ gen: 10, calls: ids(3, "c"), trades: ids(6), videos: [], days: { d1: { a: 1 } }, meta: { feed: { items: [] }, sources: {} }, copy: { lastRunAt: null }, tokenSet: true });
const none = () => ({ changed: [], removed: [] });
const delta = (over: Partial<SheetDelta["lists"]> = {}, maps: Partial<SheetDelta["maps"]> = {}, count: Partial<SheetDelta["count"]> = {}): SheetDelta => ({
  delta: true,
  gen: 11,
  lists: { calls: none(), trades: none(), videos: none(), ...over },
  maps: { days: { changed: {}, removed: [] }, meta: { changed: {}, removed: [] }, ...maps },
  count: { calls: 3, trades: 6, videos: 0, days: 1, meta: 2, ...count },
  copy: { lastRunAt: "now" },
  tokenSet: false,
});
const order = (s: HeldSheet | null, k: "calls" | "trades" | "videos" = "trades") => s?.[k].map((x) => x.id).join(" ");

describe("the documents that changed, put into the sheet a tab holds", () => {
  it("takes the number and what is said with every answer, and keeps what did not change as it was", () => {
    const h = held();
    const m = mergeSheet(h, delta())!;
    expect(m.gen).toBe(11);
    expect(m.copy).toEqual({ lastRunAt: "now" });
    expect(m.tokenSet).toBe(false);
    expect(m.trades).toBe(h.trades);
    expect(m.calls).toBe(h.calls);
    expect(m.meta).toBe(h.meta);
    // One trade changed: the calls and the meta are still the same objects.
    const one = mergeSheet(h, delta({ trades: { changed: [{ doc: { id: "t002", v: 9 }, prev: "t001" }], removed: [] } }))!;
    expect(one.trades).not.toBe(h.trades);
    expect(one.trades[2]).toEqual({ id: "t002", v: 9 });
    expect(one.trades[1]).toBe(h.trades[1]);
    expect(one.calls).toBe(h.calls);
    expect(h.trades[2]).toEqual({ id: "t002", v: 0 });
  });
  it("puts a new document where the server has it: first, in the middle, last, and several in a row", () => {
    const put = (changed: { id: string; prev: string | null }[], n: number) => mergeSheet(held(), delta({ trades: { changed: changed.map((c) => ({ doc: { id: c.id }, prev: c.prev })), removed: [] } }, {}, { trades: n }));
    expect(order(put([{ id: "a", prev: null }], 7))).toBe("a t000 t001 t002 t003 t004 t005");
    expect(order(put([{ id: "t002x", prev: "t002" }], 7))).toBe("t000 t001 t002 t002x t003 t004 t005");
    expect(order(put([{ id: "z", prev: "t005" }], 7))).toBe("t000 t001 t002 t003 t004 t005 z");
    expect(order(put([{ id: "a", prev: null }, { id: "b", prev: "a" }, { id: "t003", prev: "t002" }, { id: "t003a", prev: "t003" }, { id: "t003b", prev: "t003a" }, { id: "z", prev: "t005" }], 11))).toBe("a b t000 t001 t002 t003 t003a t003b t004 t005 z");
  });
  it("moves a document the tab had put at the end to where the server has it, and takes a deleted one out", () => {
    const h = { ...held(), trades: [...ids(6), { id: "t0025" }] };
    expect(order(mergeSheet(h, delta({ trades: { changed: [{ doc: { id: "t0025" }, prev: "t002" }], removed: [] } }, {}, { trades: 7 })))).toBe("t000 t001 t002 t0025 t003 t004 t005");
    expect(order(mergeSheet(held(), delta({ trades: { changed: [], removed: ["t000", "t004", "never-held"] } }, {}, { trades: 4 })))).toBe("t001 t002 t003 t005");
    // The one before it went with it.
    expect(order(mergeSheet(held(), delta({ trades: { changed: [{ doc: { id: "t003" }, prev: "t001" }], removed: ["t002"] } }, {}, { trades: 5 })))).toBe("t000 t001 t003 t004 t005");
  });
  it("changes and removes the documents held by name", () => {
    const m = mergeSheet(held(), delta({}, { meta: { changed: { feed: { items: [1] }, dismissed: { keys: ["k"] } }, removed: ["sources"] }, days: { changed: {}, removed: ["d1"] } }, { meta: 2, days: 0 }))!;
    expect(m.meta).toEqual({ feed: { items: [1] }, dismissed: { keys: ["k"] } });
    expect(m.days).toEqual({});
  });
  it("refuses whatever does not fit what is held, so the whole sheet is read", () => {
    // A neighbour the tab does not have: something was missed.
    expect(mergeSheet(held(), delta({ trades: { changed: [{ doc: { id: "x" }, prev: "not-held" }], removed: [] } }, {}, { trades: 7 }))).toBeNull();
    // Out of the server's order.
    expect(mergeSheet(held(), delta({ trades: { changed: [{ doc: { id: "b" }, prev: "a" }, { doc: { id: "a" }, prev: null }], removed: [] } }, {}, { trades: 8 }))).toBeNull();
    // The server has a document more, or one fewer, than the tab ends up with.
    expect(mergeSheet(held(), delta({}, {}, { trades: 7 }))).toBeNull();
    expect(mergeSheet(held(), delta({}, {}, { calls: 2 }))).toBeNull();
    expect(mergeSheet(held(), delta({}, {}, { meta: 3 }))).toBeNull();
    expect(mergeSheet(held(), delta({ trades: { changed: [{ doc: { id: "t001" }, prev: "t000" }], removed: [] } }, {}, { trades: 5 }))).toBeNull();
    // Not an answer of this kind at all.
    expect(mergeSheet(held(), { delta: false } as unknown as SheetDelta)).toBeNull();
    expect(mergeSheet(held(), { ...delta(), lists: undefined } as unknown as SheetDelta)).toBeNull();
    expect(mergeSheet(held(), { ...delta(), gen: "11" } as unknown as SheetDelta)).toBeNull();
    expect(mergeSheet(held(), delta({ trades: { changed: [{ doc: {} as { id: string }, prev: null }], removed: [] } }))).toBeNull();
    expect(mergeSheet({ ...held(), trades: undefined } as unknown as HeldSheet, delta())).toBeNull();
  });
});

describe.skipIf(!process.env.DATABASE_URL)("asking the server what changed in the sheet", () => {
  it("brings a tab to exactly what the whole sheet says, whatever was written, missed or deleted, and reads it whole when it cannot tell", async () => {
    const { initSchema, callSheetStore, callSheetGen } = await import("../server/storage");
    const { sql } = await import("../server/db");
    await initSchema();
    await callSheetStore.clear();
    const express = (await import("express")).default;
    const { registerCallSheetRoutes, applyCallWrites } = await import("../server/call-sheet-api");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.account = { isOwner: true };
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet`;
    const AT = "2026-01-01T00:00:00.000Z";
    const put = (c: string, id: string, d: Record<string, unknown>) => callSheetStore.set(c, id, JSON.stringify(d), AT);
    const full = async () => (await (await fetch(url)).json()) as any;
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    let fail = false;
    globalThis.fetch = ((u: any, init?: any) => {
      if (typeof u !== "string" || !u.startsWith("/")) return realFetch(u, init);
      asked.push(u);
      if (fail) return Promise.reject(new TypeError("Failed to fetch"));
      return realFetch(new URL(u, url), init);
    }) as typeof fetch;
    try {
      const { readSheet } = await import("../client/src/lib/call-sheet");
      // Ids as the tasks write them, with the cases a sort order can disagree on.
      const tradeIds = ["2026-03-10-zz-1", "2026-03-10-zz-10", "2026-03-10-zz-2", "2026-03-10-ZZ-3", "2026-03-10_aa-1", "2026-03-09-zz-1", "a", "B", "b", "_x", "10", "9"];
      for (const id of tradeIds) await put("trades", id, { instrument: "BTC", entry: 100, stop: 95 });
      for (let i = 0; i < 8; i++) await put("calls", `2026-03-${10 + i}__zz-alba`, { items: [{ instrument: "BTC", levels: [{ price: 100 + i }] }] });
      await put("videos", "v1", { title: "one" });
      await put("days", "2026-03-10", { events: [] });
      await put("meta", "sources", { sources: { "zz-alba": { name: "Alba" } } });
      await put("meta", "pinegen", { x: "code the page never sees" });
      await put("meta", "artifactSync", { lastRunAt: "2026-03-10T10:00:00Z", hashes: { a: 1 } });

      let tab = await readSheet(null);
      expect(asked).toEqual(["/api/call-sheet"]);
      /** The tab's next read; `whole` says whether it had to read the whole sheet. It ends equal to the whole sheet, in the same order. */
      const sync = async (whole = false) => {
        asked.length = 0;
        const before = tab;
        tab = await readSheet(tab);
        const now = await full();
        expect(tab).toEqual(now);
        for (const k of ["calls", "trades", "videos"] as const) expect(tab[k].map((x: any) => x.id)).toEqual(now[k].map((x: any) => x.id));
        expect(asked.length > 1 || !asked[0].includes("?since=")).toBe(whole);
        return before;
      };
      // The first ask counts the documents and reads the whole sheet once; from then on, what changed.
      await sync(true);
      await sync();
      expect(asked).toEqual([`/api/call-sheet?since=${callSheetGen.docs}`]);

      // The coach moved a stop: one document, and the rest of what the tab holds is the same objects.
      await applyCallWrites([{ op: "update", collection: "trades", id: "2026-03-10-zz-2", data: { stop: 99 } }], AT);
      const was = await sync();
      expect(tab.trades.find((t: any) => t.id === "2026-03-10-zz-2")).toMatchObject({ stop: 99, entry: 100 });
      expect(tab.calls).toBe(was.calls);
      expect(tab.trades.filter((t: any, i: number) => t !== was.trades[i]).length).toBe(1);

      // New ones in every place of the order, a deleted one, the reader's own choice, the copy task's record, and
      // documents the page never holds: all in one read (a burst, or events missed while the laptop slept).
      await put("trades", "0-first", { entry: 1 });
      await put("trades", "2026-03-10-zz-11", { entry: 2 });
      await put("trades", "zz-last", { entry: 3 });
      await put("trades", "C", { entry: 4 });
      await callSheetStore.remove("trades", "2026-03-09-zz-1");
      await callSheetStore.remove("calls", "2026-03-12__zz-alba");
      await put("calls", "2026-03-30__zz-alba", { items: [] });
      await put("videos", "v0", { title: "zero" });
      await put("days", "2026-03-11", { events: [1] });
      await callSheetStore.remove("days", "2026-03-10");
      await applyCallWrites([{ op: "update", collection: "meta", id: "dismissed", data: { keys: ["k1"] } }], AT);
      await put("meta", "pinegen", { x: "more code" });
      await put("meta", "artifactSync", { lastRunAt: "2026-03-11T10:00:00Z", lastCopied: 4 });
      await sync();
      expect(tab.copy.lastRunAt).toBe("2026-03-11T10:00:00Z");
      expect("pinegen" in tab.meta).toBe(false);
      expect(tab.trades.some((t: any) => t.id === "2026-03-09-zz-1")).toBe(false);

      // Written, then deleted, then written again before the tab asked; and a document deleted that the tab never saw.
      await put("trades", "2026-03-10-zz-2", { entry: 100, stop: 101 });
      await callSheetStore.remove("trades", "2026-03-10-zz-2");
      await put("trades", "came-and-went", { entry: 5 });
      await callSheetStore.remove("trades", "came-and-went");
      await sync();
      await put("trades", "2026-03-10-zz-2", { entry: 100, stop: 97 });
      await sync();
      expect(tab.trades.find((t: any) => t.id === "2026-03-10-zz-2").stop).toBe(97);

      // Many small steps, each read as it lands: every one ends equal to the whole sheet.
      let r = 5;
      const R = (n: number) => (r = (r * 48271) % 2147483647) % n;
      for (let i = 0; i < 120; i++) {
        const c = ["trades", "trades", "calls", "videos", "days", "meta"][R(6)];
        const id = c === "meta" ? ["feed", "coachPrefs", "untracked", "tools", "sources"][R(5)] : `${["x", "X", "2026-03-1", "_", "m"][R(5)]}${R(14)}`;
        if (R(4) === 0) await callSheetStore.remove(c, id);
        else await put(c, id, { n: i, stop: R(1000) });
        if (R(3) > 0) await sync();
      }
      await sync();
      await sync();

      // The connection drops mid-read: the tab keeps what it had, and the next read brings it level.
      await put("trades", "a", { entry: 100, stop: 91 });
      fail = true;
      await expect(readSheet(tab)).rejects.toThrow();
      fail = false;
      await sync();
      expect(tab.trades.find((t: any) => t.id === "a").stop).toBe(91);

      // A number from before this server started (a restart, a deploy), or one it never gave: the whole sheet.
      await put("trades", "a", { entry: 100, stop: 92 });
      tab = { ...tab, gen: tab.gen - 1_000_000 } as typeof tab;
      await sync(true);
      expect(asked.length).toBe(2);
      tab = { ...tab, gen: tab.gen + 5 } as typeof tab;
      await sync(true);
      for (const bad of ["abc", "-1", "1e3", ""]) expect(await (await fetch(`${url}?since=${bad}`)).json()).toEqual({ delta: false });

      // Another writer the log knows nothing of (the old server during a deploy, a hand in the database): a stop
      // moved, a trade added, a trade deleted. The tab's next read is the whole sheet, and it has all three.
      for (const foreign of [
        () => sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ entry: 100, stop: 55 })}, version = version + 1 WHERE collection = 'trades' AND id = 'a'`,
        () => sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('trades', 'from-elsewhere', '{"entry":7}', 1, ${AT})`,
        () => sql`DELETE FROM call_sheet_docs WHERE collection = 'trades' AND id = 'from-elsewhere'`,
      ]) {
        await sync();
        await foreign();
        await sync(true);
        await sync();
      }
      expect(tab.trades.find((t: any) => t.id === "a").stop).toBe(55);
      // The same while a write of ours also landed: still the whole sheet, never a part of it.
      await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ entry: 100, stop: 56 })}, version = version + 1 WHERE collection = 'trades' AND id = 'a'`;
      await put("trades", "b", { entry: 8 });
      await sync(true);
      expect(tab.trades.find((t: any) => t.id === "a").stop).toBe(56);

      // More at once than is worth sending one by one: the whole sheet, once.
      for (let i = 0; i < 301; i++) await put("videos", `bulk-${i}`, { n: i });
      await sync(true);
      await sync();

      // An older server knows nothing of `?since=` and answers with the sheet itself: taken as it is.
      const now = await full();
      const inner = globalThis.fetch;
      globalThis.fetch = (async (u: any) => (typeof u === "string" && u.includes("?since=") ? new Response(JSON.stringify({ ...now, gen: 1 }), { headers: { "Content-Type": "application/json" } }) : inner(u))) as typeof fetch;
      expect(await readSheet(tab)).toEqual({ ...now, gen: 1 });
      globalThis.fetch = inner;

      // The store emptied: nothing is left on the tab either.
      await callSheetStore.clear();
      await sync(true);
      expect(tab.trades).toEqual([]);
      expect(tab.meta).toEqual({});
    } finally {
      globalThis.fetch = realFetch;
      server.close();
    }
  }, 120_000);

  it("answers the page's own save with that document alone, and a number it does not know in a few bytes", async () => {
    const { initSchema, callSheetStore, callSheetGen } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const { sheetDelta } = await import("../server/call-sheet-api");
    for (let i = 0; i < 400; i++) await callSheetStore.set("trades", `t${String(i).padStart(4, "0")}`, JSON.stringify({ entry: i, note: "x".repeat(500) }), "2026-01-01T00:00:00.000Z");
    // The first count; from the number it leaves, one write is one document.
    expect(await sheetDelta(callSheetGen.docs)).toBeNull();
    const at = callSheetGen.docs;
    await callSheetStore.set("trades", "t0200", JSON.stringify({ entry: 200, stop: 190 }), "2026-01-02T00:00:00.000Z");
    const d = (await sheetDelta(at))!;
    expect(d.gen).toBe(at + 1);
    expect(d.lists.trades).toEqual({ changed: [{ doc: { entry: 200, stop: 190, id: "t0200" }, prev: "t0199" }], removed: [] });
    expect(d.count.trades).toBe(400);
    expect(JSON.stringify(d).length).toBeLessThan(600);
    expect(await sheetDelta(at - 1)).toBeNull();
    expect(await sheetDelta(at + 2)).toBeNull();
    expect((await sheetDelta(at + 1))!.lists.trades.changed).toEqual([]);
  });
});
