import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A tab that is sent only what changed never reads the whole sheet to put right what it holds wrongly. So every way
 * it can come to hold something the server does not have is tried here, and has to end level with the server: a
 * stop on a chart that the server never took costs money. Made-up coaches and prices throughout.
 */

/** `between`: run once, after a query whose text matches came back and before its caller sees it (or, with `fail`, in its place). */
const db = vi.hoisted(() => ({ between: null as null | { text: RegExp; first?: string; run: () => Promise<unknown>; fail?: boolean }, asked: [] as string[] }));
vi.mock("../server/db", async (original) => {
  const real = await original<typeof import("../server/db")>();
  const sql = new Proxy(real.sql, {
    apply(target, self, args) {
      const text = Array.isArray(args[0]?.raw) ? args[0].join("?") : "";
      if (/FROM call_sheet_docs/.test(text)) db.asked.push(text);
      const b = db.between;
      if (b && b.text.test(text) && (b.first == null || args[1] === b.first)) {
        db.between = null;
        return (async () => {
          const rows = await Reflect.apply(target as any, self, args);
          await b.run();
          if (b.fail) throw new Error("the connection was lost");
          return rows;
        })();
      }
      return Reflect.apply(target as any, self, args);
    },
  });
  return { ...real, sql };
});

const AT = "2026-01-01T00:00:00.000Z";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
let closeServer = () => {};
afterEach(() => {
  globalThis.fetch = realFetch;
  closeServer();
  db.between = null;
  vi.restoreAllMocks();
});

/** A server just started, with a few trades. */
async function server() {
  vi.resetModules();
  const storage = await import("../server/storage");
  const { sql } = await import("../server/db");
  await storage.initSchema();
  await storage.callSheetStore.clear();
  const api = await import("../server/call-sheet-api");
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
  api.registerCallSheetRoutes(app);
  const http = app.listen(0);
  closeServer = () => http.close();
  const base = `http://127.0.0.1:${(http.address() as any).port}`;
  const put = (c: string, id: string, d: Record<string, unknown>) => storage.callSheetStore.set(c, id, JSON.stringify(d), AT);
  await put("trades", "a", { instrument: "BTC", stop: 95, own: { stop: 95 } });
  await put("trades", "b", { instrument: "ETH", stop: 1 });
  await put("meta", "sources", { sources: {} });
  const full = async () => (await (await realFetch(`${base}/api/call-sheet`)).json()) as any;
  return { ...storage, ...api, sql, base, put, full };
}

describe.skipIf(!process.env.DATABASE_URL)("a tab sent only what changed ends level with the server", () => {
  /** An open tab: the page's own cache and reading code against the real routes. `line` says what each request meets. */
  async function tab() {
    const s = await server();
    const asked: string[] = [];
    const line = { put: null as null | ((n: number) => Promise<"fail" | "pass">), get: null as null | (() => Promise<"fail" | "pass">), puts: 0 };
    globalThis.fetch = (async (u: any, init?: any) => {
      if (typeof u !== "string" || !u.startsWith("/")) return realFetch(u, init);
      const method = init?.method ?? "GET";
      asked.push(`${method} ${u}`);
      if (method === "PUT" && line.put && (await line.put(line.puts++)) === "fail") throw new TypeError("Failed to fetch");
      const get = line.get;
      if (method !== "GET" || !get) return realFetch(s.base + u, init);
      // The answer is the server's of now; it reaches the tab when the line lets it.
      const r = await realFetch(s.base + u, init);
      const text = await r.text();
      if ((await get()) === "fail") throw new TypeError("Failed to fetch");
      return new Response(text, { status: r.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const { QueryObserver } = await import("@tanstack/react-query");
    const { queryClient } = await import("../client/src/lib/queryClient");
    const lib = await import("../client/src/lib/call-sheet");
    const KEY = ["/api/call-sheet"];
    // As a page does: the key alone, no reading function of its own.
    const off = new QueryObserver<any>(queryClient, { queryKey: KEY, staleTime: 60_000 }).subscribe(() => {});
    const held = () => queryClient.getQueryData<any>(KEY);
    await vi.waitFor(() => expect(held()).toBeTruthy());
    const stop = (id = "a") => held()?.trades.find((t: any) => t.id === id)?.own?.stop;
    /** The server wrote and said so. */
    const change = async (id: string, data: Record<string, unknown>) => {
      await s.applyCallWrites([{ op: "update", collection: "trades", id, data }]);
      lib.invalidateCallSheet(false, s.callSheetGen.docs);
    };
    /** Nothing on its way any more, and what the tab holds is the whole sheet, in its order. */
    const level = async () => {
      await vi.waitFor(async () => {
        expect(queryClient.isFetching({ queryKey: KEY })).toBe(0);
        const now = await s.full();
        expect({ ...held(), gen: 0 }).toEqual({ ...now, gen: 0 });
      }, { timeout: 3000 });
    };
    asked.length = 0;
    return { ...s, ...lib, queryClient, KEY, asked, line, held, stop, change, level, off };
  }
  const gate = () => {
    let open!: (how: "fail" | "pass") => void;
    const wait = new Promise<"fail" | "pass">((r) => (open = r));
    return { wait, open };
  };

  it("every reader of the sheet asks for what changed: the key alone reads through readSheet", async () => {
    const t = await tab();
    await t.change("b", { stop: 2 });
    await t.level();
    expect(t.asked).toEqual([expect.stringMatching(/^GET \/api\/call-sheet\?since=\d+$/)]);
    expect(t.held().trades.find((x: any) => x.id === "b").stop).toBe(2);
    // And that code is loaded on every page: the app's event line brings it in.
    const { readFileSync } = await import("node:fs");
    const src = (f: string) => readFileSync(new URL(`../client/src/${f}`, import.meta.url), "utf8");
    expect(src("App.tsx")).toMatch(/import \{[^}]*useLiveUpdates[^}]*\} from "@\/lib\/live"/);
    expect(src("lib/live.ts")).toMatch(/import \{[^}]*\} from "\.\/call-sheet"/);
  });

  it("two saves at once that both failed: the unsaved stop does not stay on the chart", async () => {
    const t = await tab();
    const gates = [gate(), gate()];
    t.line.put = (n) => gates[n].wait;
    const p1 = t.saveCallDoc("trades", "a", { own: { stop: 90 } }, true).catch(() => "failed");
    const p2 = t.saveCallDoc("trades", "a", { own: { stop: 91 } }, true).catch(() => "failed");
    expect(t.stop()).toBe(91);
    gates[0].open("fail");
    await p1;
    gates[1].open("fail");
    expect(await p2).toBe("failed");
    await t.level();
    expect(t.stop()).toBe(95);
    // Read whole: what changed since would have been put into the unsaved value.
    expect(t.asked.filter((a) => a.startsWith("GET"))).toEqual(["GET /api/call-sheet"]);
    // And what changed is asked for again from then on.
    t.asked.length = 0;
    await t.change("b", { stop: 3 });
    await t.level();
    expect(t.asked).toEqual([expect.stringMatching(/\?since=/)]);
  });

  it("the same with the line down for the reads too: the first read that gets through is the whole sheet", async () => {
    const t = await tab();
    const gates = [gate(), gate()];
    t.line.put = (n) => gates[n].wait;
    t.line.get = async () => "fail";
    const p1 = t.saveCallDoc("trades", "a", { own: { stop: 90 } }, true).catch(() => "failed");
    const p2 = t.saveCallDoc("trades", "a", { own: { stop: 91 } }, true).catch(() => "failed");
    gates[0].open("fail");
    await p1;
    gates[1].open("fail");
    await p2;
    await vi.waitFor(() => expect(t.queryClient.isFetching({ queryKey: t.KEY })).toBe(0));
    expect(t.stop()).toBe(90);
    // The line is back, and something else changes.
    t.line.get = null;
    t.line.put = null;
    t.asked.length = 0;
    await t.change("b", { stop: 4 });
    await t.level();
    expect(t.stop()).toBe(95);
    expect(t.asked).toEqual(["GET /api/call-sheet"]);
  });

  it("a save that failed while a read was on its way: the read is not put into the unsaved value", async () => {
    const t = await tab();
    const save = gate();
    t.line.put = () => save.wait;
    const p = t.saveCallDoc("trades", "a", { own: { stop: 80 } }, true).catch(() => "failed");
    expect(t.stop()).toBe(80);
    // A read starts from the tab as it is now, unsaved stop and all, and is held up on the line.
    const read = gate();
    t.line.get = () => read.wait;
    await t.change("b", { stop: 5 });
    await vi.waitFor(() => expect(t.asked.some((a) => a.includes("?since="))).toBe(true));
    save.open("fail");
    expect(await p).toBe("failed");
    t.line.get = null;
    read.open("pass");
    await t.level();
    expect(t.stop()).toBe(95);
    for (let i = 6; i < 9; i++) await t.change("b", { stop: i });
    await t.level();
    expect(t.stop()).toBe(95);
  });

  it("a save that failed after a read put what changed into the unsaved value", async () => {
    const t = await tab();
    const save = gate();
    t.line.put = () => save.wait;
    const p = t.saveCallDoc("trades", "a", { own: { stop: 80 } }, true).catch(() => "failed");
    await t.change("b", { stop: 5 });
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "b").stop).toBe(5));
    expect(t.stop()).toBe(80);
    save.open("fail");
    expect(await p).toBe("failed");
    await t.level();
    expect(t.stop()).toBe(95);
  });

  it("two saves that reached the server in the other order: the tab shows the one the server kept", async () => {
    const t = await tab();
    const first = gate();
    // The first is held up on the line until the second is through.
    t.line.put = async (n) => (n === 0 ? first.wait : "pass");
    const p1 = t.saveCallDoc("trades", "a", { own: { stop: 90 } }, true);
    const p2 = t.saveCallDoc("trades", "a", { own: { stop: 91 } }, true);
    await p2;
    expect(t.stop()).toBe(91);
    first.open("pass");
    await p1;
    await t.level();
    expect(t.stop()).toBe(90);
    // What changed was enough: both saves are in this server's own record.
    expect(t.asked.filter((a) => a.startsWith("GET"))).toEqual([expect.stringMatching(/\?since=/)]);
  });

  it("a read from before the save that lands after it: the saved stop comes back", async () => {
    const t = await tab();
    const read = gate();
    t.line.get = () => read.wait;
    await t.change("b", { stop: 5 });
    await vi.waitFor(() => expect(t.asked.some((a) => a.includes("?since="))).toBe(true));
    const save = gate();
    t.line.put = () => save.wait;
    const p = t.saveCallDoc("trades", "a", { own: { stop: 70 } }, true);
    // The read, made before the server had the stop, lands over it; then the save comes back.
    t.line.get = null;
    read.open("pass");
    await vi.waitFor(() => expect(t.stop()).toBe(95));
    save.open("pass");
    await p;
    await t.level();
    expect(t.stop()).toBe(70);
  });

  it("a whole read that came back but never reached what the tab holds answers for no doubt", async () => {
    const t = await tab();
    t.doubtSheet();
    // Read, and let go: as when a newer read begins in the same moment.
    await t.readSheet();
    expect(t.asked).toEqual(["GET /api/call-sheet"]);
    t.asked.length = 0;
    await t.change("b", { stop: 6 });
    await t.level();
    expect(t.asked).toEqual(["GET /api/call-sheet"]);
    t.asked.length = 0;
    await t.change("b", { stop: 7 });
    await t.level();
    expect(t.asked).toEqual([expect.stringMatching(/\?since=/)]);
  });

  it("nothing but the saving code above puts a value of its own into the sheet a tab holds", async () => {
    // Whoever does must answer for it as saveCallDoc does (doubtSheet, a read after), or the tab never ends level.
    const { readFileSync, readdirSync } = await import("node:fs");
    const root = new URL("../client/src/", import.meta.url);
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f.replace(/\\/g, "/") !== "lib/call-sheet.ts");
    expect(files.length).toBeGreaterThan(100);
    const writes = files.filter((f) => /setQueryData(<[^>(]*>)?\(\s*(\["\/api\/call-sheet"\]|SHEET\b)/.test(readFileSync(new URL(f, root), "utf8")));
    expect(writes).toEqual([]);
  });

  it("one save alone that succeeds asks for nothing more", async () => {
    const t = await tab();
    await t.saveCallDoc("trades", "a", { own: { stop: 60 } }, true);
    await wait(100);
    expect(t.asked).toEqual(["PUT /api/call-sheet/docs/trades/a"]);
    expect(t.stop()).toBe(60);
  });

  it("the event line came back: the whole sheet, which also has what was changed in the database by hand", async () => {
    const t = await tab();
    // No version raised: nothing the server keeps count of moves.
    await t.sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "ETH", stop: 44 })} WHERE collection = 'trades' AND id = 'b'`;
    await t.change("a", { note: "x" });
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "a").note).toBe("x"));
    expect(t.held().trades.find((x: any) => x.id === "b").stop).toBe(1);
    t.asked.length = 0;
    t.doubtSheet();
    t.invalidateCallSheet(false);
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "b").stop).toBe(44));
    expect(t.asked).toEqual(["GET /api/call-sheet"]);
    // And the page does that when its line is back.
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("../client/src/lib/live.ts", import.meta.url), "utf8")).toMatch(/doubtSheet\(\);\s+invalidateCallSheet\(false\);\s+invalidateCallSheet\(true\);/);
  });

  it("the last whole read is over an hour old: the next change reads the whole sheet", async () => {
    const t = await tab();
    await t.sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "ETH", stop: 44 })} WHERE collection = 'trades' AND id = 'b'`;
    await t.change("a", { note: "x" });
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "a").note).toBe("x"));
    expect(t.asked).toEqual([expect.stringMatching(/\?since=/)]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 61 * 60_000);
    t.asked.length = 0;
    await t.change("a", { note: "y" });
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "b").stop).toBe(44));
    expect(t.asked).toEqual(["GET /api/call-sheet"]);
    // Once: the hour starts again.
    t.asked.length = 0;
    await t.change("a", { note: "z" });
    await vi.waitFor(() => expect(t.held().trades.find((x: any) => x.id === "a").note).toBe("z"));
    expect(t.asked).toEqual([expect.stringMatching(/\?since=/)]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("the server knows when what changed is not the whole story", () => {
  /** The first stamp taken: from the number returned, this server's writes are the story. */
  const started = async () => {
    const s = await server();
    expect(await s.sheetDelta(s.callSheetGen.docs)).toBeNull();
    return { ...s, at: s.callSheetGen.docs };
  };
  const changedIds = (d: any) => d?.lists.trades.changed.map((c: any) => c.doc.id);

  it("another writer deleted one document and wrote another, both at version 1: seen", async () => {
    const s = await started();
    await s.sql`DELETE FROM call_sheet_docs WHERE collection = 'trades' AND id = 'b'`;
    await s.sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('trades', 'c', '{"stop":7}', 1, ${AT})`;
    // As many documents as before, and their versions add up to the same.
    expect(await s.sheetDelta(s.at)).toBeNull();
    expect((await s.full()).trades.map((t: any) => t.id)).toEqual(["a", "c"]);
    // And from the new number this server's own writes are told one by one again.
    const at = s.callSheetGen.docs;
    await s.put("trades", "a", { stop: 96 });
    await s.callSheetStore.remove("trades", "c");
    await s.put("trades", "d", { stop: 1 });
    const d = await s.sheetDelta(at);
    expect(changedIds(d)).toEqual(["a", "d"]);
    expect(d!.lists.trades.removed).toEqual(["c"]);
  });

  it("another writer's change of a version alone is seen, whichever document it is", async () => {
    const s = await started();
    // Two documents swap versions: the sum of the versions is what it was.
    await s.put("trades", "a", { stop: 96 });
    const at = s.callSheetGen.docs;
    await s.sql`UPDATE call_sheet_docs SET version = CASE id WHEN 'a' THEN 1 ELSE 2 END WHERE collection = 'trades' AND id IN ('a', 'b')`;
    expect(await s.sheetDelta(at)).toBeNull();
  });

  it("a stamp taken while a write of this server's was under way is not taken for another writer's", async () => {
    const s = await started();
    // The database is stamped, and before the answer is looked at a write of ours lands.
    db.between = { text: /SELECT coalesce\(sum\(/, run: () => s.put("trades", "b", { stop: 2 }) };
    expect(await s.sheetDelta(s.at)).toBeNull();
    // The whole sheet that once; the record of what changed was kept, and the number moved only by the write.
    expect(s.callSheetGen.docs).toBe(s.at + 1);
    expect(changedIds(await s.sheetDelta(s.at))).toEqual(["b"]);
  });

  it("a write that failed, and may have landed all the same, is not counted on", async () => {
    const s = await started();
    db.between = { text: /INSERT INTO call_sheet_docs/, run: async () => {}, fail: true };
    await expect(s.put("trades", "b", { stop: 3 })).rejects.toThrow();
    // It did land. The tab is not told "nothing changed": it reads the whole sheet.
    expect(await s.sheetDelta(s.at)).toBeNull();
    expect((await s.full()).trades.find((t: any) => t.id === "b").stop).toBe(3);
    const at = s.callSheetGen.docs;
    expect(at).toBeGreaterThan(s.at);
    await s.put("trades", "a", { stop: 97 });
    expect(changedIds(await s.sheetDelta(at))).toEqual(["a"]);
    // One the database refused outright leaves the next answer whole too, and the one after it a part.
    await expect(s.callSheetStore.set("trades", "nul", "\u0000", AT)).rejects.toThrow();
    expect(await s.sheetDelta(s.callSheetGen.docs)).toBeNull();
    expect(changedIds(await s.sheetDelta(s.callSheetGen.docs))).toEqual([]);
  });

  it("past 2,000 changed documents the record starts again: an older number reads the whole sheet", async () => {
    const s = await started();
    for (let i = 0; i < 2000; i += 100) await Promise.all(Array.from({ length: 100 }, (_, k) => s.put("days", `d${i + k}`, { n: 1 })));
    // 2,000 names are kept: more than is sent one by one, but still known.
    expect(await s.callSheetStore.withNeighbours("days", ["d0"])).toHaveLength(1);
    const { docsChangedAfter } = s;
    expect((await docsChangedAfter(s.at))!.length).toBe(2000);
    await s.put("days", "one-more", { n: 1 });
    expect(await docsChangedAfter(s.at)).toBeNull();
    const at = s.callSheetGen.docs;
    await s.put("trades", "a", { stop: 98 });
    expect(await docsChangedAfter(at)).toEqual([["trades", "a"]]);
  });

  it("the number sent with what changed is the one from before the documents were read", async () => {
    const s = await started();
    await s.put("trades", "a", { stop: 96 });
    // While the changed documents are read, another is written.
    db.between = { text: /SELECT d\.id, d\.body/, first: "trades", run: () => s.put("trades", "b", { stop: 2 }) };
    const d = (await s.sheetDelta(s.at))!;
    expect(d.gen).toBe(s.at + 1);
    // So the next ask, from that number, has it.
    expect(changedIds(await s.sheetDelta(d.gen))).toEqual(["b"]);
  });

  it("the copy task's record read for an answer does not replace the newer one this server keeps", async () => {
    const s = await started();
    await s.put("meta", "artifactSync", { lastRunAt: "one" });
    await s.callSheetStore.get("meta", "artifactSync");
    // The answer reads the record, and before it is back the task writes the next one.
    db.between = { text: /SELECT (d\.id, d\.body|body, version, updated_at)/, first: "meta", run: () => s.put("meta", "artifactSync", { lastRunAt: "two" }) };
    expect(((await s.sheetDelta(s.at))!.copy as any).lastRunAt).toBe("one");
    expect(db.between).toBeNull();
    expect(JSON.parse((await s.callSheetStore.get("meta", "artifactSync"))!.body).lastRunAt).toBe("two");
  });

  it("letting go of what was read (another server wrote) lets go of the record of what changed", async () => {
    const s = await started();
    await s.put("trades", "a", { stop: 96 });
    // Not seen by the stamp: no version moved.
    await s.sql`UPDATE call_sheet_docs SET body = '{"stop":44}', updated_at = 'later' WHERE collection = 'trades' AND id = 'b'`;
    expect(changedIds(await s.sheetDelta(s.at))).toEqual(["a"]);
    s.callSheetStore.reread("docs");
    expect(await s.sheetDelta(s.at)).toBeNull();
    expect((await s.full()).trades.find((t: any) => t.id === "b").stop).toBe(44);
    // From the number after it, this server's writes are the story again.
    expect(changedIds(await s.sheetDelta(s.callSheetGen.docs))).toEqual([]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("what changed, on a server that built the sheet ahead of the first page", () => {
  const ask = async (base: string, path = "") => (await (await realFetch(`${base}/api/call-sheet${path}`)).json()) as any;
  beforeEach(() => void (db.asked.length = 0));

  it("a tab open through the deploy asks with its old number first: what was built ahead is still what is sent", async () => {
    const s = await server();
    await s.warmCallSheet();
    const gen = s.callSheetGen.docs;
    db.asked.length = 0;
    expect(await ask(s.base, `?since=${gen - 100_000}`)).toEqual({ delta: false });
    expect(s.callSheetGen.docs).toBe(gen);
    expect((await ask(s.base)).gen).toBe(gen);
    // No document was read for either.
    expect(db.asked.filter((q) => /\bbody\b/.test(q))).toEqual([]);
  });

  it("a tab opened after the start is sent what changed from its first change on", async () => {
    const s = await server();
    await s.warmCallSheet();
    const { gen } = await ask(s.base);
    await s.put("trades", "c", { stop: 3 });
    const d = await ask(s.base, `?since=${gen}`);
    expect(d.delta).toBe(true);
    expect(d.lists.trades.changed.map((c: any) => c.doc.id)).toEqual(["c"]);
  });

  it("the replaced server wrote after a tab read the sheet: the server's own look ends what changed, and the tab reads it whole", async () => {
    const s = await server();
    await s.warmCallSheet(200);
    const { gen } = await ask(s.base);
    // No version raised, so only the look at names, versions and times sees it.
    await s.sql`UPDATE call_sheet_docs SET body = '{"stop":44}', updated_at = 'later' WHERE collection = 'trades' AND id = 'b'`;
    await s.put("trades", "c", { stop: 3 });
    expect((await ask(s.base, `?since=${gen}`)).delta).toBe(true);
    await vi.waitFor(() => expect(s.callSheetGen.docs).toBeGreaterThan(gen + 1), { timeout: 3000 });
    expect(await ask(s.base, `?since=${gen}`)).toEqual({ delta: false });
    expect((await ask(s.base)).trades.find((t: any) => t.id === "b").stop).toBe(44);
  });
});
