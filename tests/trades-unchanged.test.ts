import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, get, type IncomingMessage, type Server } from "node:http";
import postgres from "postgres";
import { BREAKEVEN_AT, REPLAY_VERSION, STOP_WIDTHS, parseReplay } from "../shared/placement";

/**
 * GET /api/trades answered "not changed" from the rows' version numbers (storage.tradesMark), without reading the
 * journal. The one thing that matters: it never says so when the list a page holds is not the list there is.
 */
const DB = process.env.DATABASE_URL;
type Storage = import("../server/storage").DatabaseStorage;
let pg: ReturnType<typeof postgres>;
let server: Server;
let url: string;
let mine: Storage;
let theirs: Storage;

const trade = (extra: Record<string, unknown> = {}) =>
  ({ symbol: "NQ", direction: "long", size: 1, sizeUnit: "base", pointValue: 1, entryPrice: 100, initialStop: 90, entryTime: "2026-08-03T09:30:00.000Z", status: "open", ...extra }) as any;

/** A tab: remembers its last answer and asks with its tag, as a browser does. */
class Tab {
  tag = "";
  body = "";
  constructor(readonly s: Storage) {}
  async ask(headers: Record<string, string> = {}): Promise<number> {
    // Not fetch: Node's adds "no-cache" to any ask that names a tag, which a browser's own cache does not.
    const res = await new Promise<IncomingMessage>((ok, no) => get(url, { headers: { "x-user": String(this.s.userId), ...(this.tag ? { "if-none-match": this.tag } : {}), ...headers } }, ok).on("error", no));
    let body = "";
    for await (const part of res.setEncoding("utf8")) body += part;
    if (res.statusCode === 200) [this.tag, this.body] = [String(res.headers.etag), body];
    // Whatever the answer was, the tab now holds the truth.
    expect(JSON.parse(this.body)).toEqual(JSON.parse(JSON.stringify(await this.s.listTrades())));
    return res.statusCode!;
  }
}

beforeAll(async () => {
  if (!DB) return;
  pg = postgres(DB, { prepare: false });
  const { initSchema, accounts, storageFor } = await import("../server/storage");
  const { registerTradeRoutes } = await import("../server/trade-routes");
  await initSchema();
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  mine = storageFor((await accounts.create({ googleSub: `tu-${stamp}`, email: `tu-${stamp}@x.test` })).id);
  theirs = storageFor((await accounts.create({ googleSub: `tv-${stamp}`, email: `tv-${stamp}@x.test` })).id);
  const app = express();
  app.use((req, _res, next) => {
    (req as any).userId = Number(req.headers["x-user"]);
    next();
  });
  registerTradeRoutes(app);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as any).port}/api/trades`;
}, 60_000);

afterAll(async () => {
  if (!DB) return;
  await new Promise((r) => server.close(r));
  await pg.end();
});

describe.skipIf(!DB)("the journal answered as not changed", () => {
  it("reads no journal for an unchanged one, and never calls a changed one unchanged", async () => {
    const a = await mine.createTrade(trade());
    const b = await mine.createTrade(trade({ symbol: "ES" }));
    const tags = await mine.listMistakeTags();
    const tag = tags.length ? tags[0] : await mine.createMistakeTag({ name: "Early", sortOrder: 1 } as any);
    const tab = new Tab(mine);
    expect(await tab.ask()).toBe(200);

    const whole = vi.spyOn(mine.constructor.prototype as Storage, "listTradesMarked");
    expect(await tab.ask()).toBe(304);
    expect(whole).not.toHaveBeenCalled();
    whole.mockRestore();

    let fill = 0;
    let image = 0;
    // Everything the list is made of, through the app and past it (another process, a hand on the database).
    const changes: [string, () => Promise<unknown>][] = [
      ["a stop moved", () => mine.updateTrade(a.id, { initialStop: 95 } as any)],
      ["a quiet write", () => mine.updateTrade(a.id, { notes: "x" } as any, undefined, { quiet: true })],
      ["a replay kept", () => mine.setReplay(b.id, "{}")],
      ["a write past the app", () => pg`UPDATE trades SET notes = 'y' WHERE id = ${a.id}`],
      ["a demon added", () => mine.updateTrade(a.id, {} as any, [tag.id])],
      ["a demon taken off", () => mine.updateTrade(a.id, {} as any, [])],
      ["a fill", async () => (fill = (await pg`INSERT INTO trade_fills (trade_id, kind, price, size, time) VALUES (${a.id}, 'add', 101, 1, '2026-08-03T10:00:00.000Z') RETURNING id`)[0].id)],
      ["a fill's price", () => pg`UPDATE trade_fills SET price = 102 WHERE id = ${fill}`],
      ["a fill gone", () => pg`DELETE FROM trade_fills WHERE id = ${fill}`],
      ["a screenshot", async () => (image = (await mine.addTradeImage(a.id, "entry", "data:image/png;base64,AAAA"))!.id)],
      ["a screenshot gone", () => pg`DELETE FROM trade_images WHERE id = ${image}`],
      ["one gone and one come in one go", () => pg.begin(async (t) => {
        await t`DELETE FROM trades WHERE id = ${b.id}`;
        await t`INSERT INTO trades (user_id, symbol, direction, size, entry_price, entry_time, status) VALUES (${mine.userId}, 'CL', 'long', 1, 100, '2026-08-03T09:30:00.000Z', 'open')`;
      })],
      ["a trade made a paper one", () => pg`UPDATE trades SET paper = true WHERE id = ${a.id}`],
      ["and back", () => pg`UPDATE trades SET paper = false WHERE id = ${a.id}`],
    ];
    for (const [what, change] of changes) {
      await change();
      expect(await tab.ask(), what).toBe(200);
      expect(await tab.ask(), `after ${what}`).toBe(304);
    }
    // Not in the list, so not a change to it.
    await mine.createTrade(trade({ paper: true }));
    await mine.updateMistakeTag(tag.id, { name: `Renamed ${Date.now()}` });
    expect(await tab.ask()).toBe(304);
    // A page reloaded past its cache is sent the list whatever its tag says.
    expect(await tab.ask({ "cache-control": "no-cache" })).toBe(200);
  });

  it("does not see a write until it is committed, and then does", async () => {
    const t = await mine.createTrade(trade());
    const tab = new Tab(mine);
    await tab.ask();
    await pg.begin(async (tx) => {
      await tx`UPDATE trades SET notes = 'under way' WHERE id = ${t.id}`;
      expect(await tab.ask()).toBe(304);
    });
    expect(await tab.ask()).toBe(200);
  });

  it("keeps list and mark of one moment, though a trade comes in between them and goes again", async () => {
    await mine.createTrade(trade());
    const proto = mine.constructor.prototype as any;
    const read = proto.tradesWhere;
    let ghost = 0;
    // The mark is read, a trade is written, and only then the list. When it has gone again the mark is the old one.
    const spy = vi.spyOn(proto, "tradesWhere").mockImplementationOnce(async function (this: any, ...args: any[]) {
      await new Promise((r) => setTimeout(r, 150));
      ghost = (await pg`INSERT INTO trades (user_id, symbol, direction, size, entry_price, entry_time, status) VALUES (${mine.userId}, 'GHOST', 'long', 1, 100, '2026-08-03T09:30:00.000Z', 'open') RETURNING id`)[0].id;
      return read.apply(this, args);
    });
    const before = await mine.tradesMark();
    const { mark, list } = await mine.listTradesMarked();
    spy.mockRestore();
    expect(ghost).toBeGreaterThan(0);
    expect(mark).toBe(before);
    expect(list.some((t) => t.symbol === "GHOST")).toBe(false);
    expect(await mine.tradesMark()).not.toBe(before);
    await pg`DELETE FROM trades WHERE id = ${ghost}`;
    expect(await mine.tradesMark()).toBe(before);
  });

  it("knows whose list it is: one person's tag gets another nothing, and one's write is not the other's change", async () => {
    await mine.createTrade(trade({ symbol: "MINE" }));
    await theirs.createTrade(trade({ symbol: "THEIRS" }));
    const a = new Tab(mine);
    const b = new Tab(theirs);
    await Promise.all([a.ask(), b.ask()]);
    // The same browser after signing in as somebody else: it still holds the other list and its tag.
    const swapped = new Tab(theirs);
    [swapped.tag, swapped.body] = [a.tag, a.body];
    expect(await swapped.ask()).toBe(200);
    expect(swapped.body).not.toContain("MINE");
    await mine.createTrade(trade());
    expect(await b.ask()).toBe(304);
    expect(await a.ask()).toBe(200);
    // A trade handed over is gone here and new there.
    const t = await mine.createTrade(trade({ symbol: "HANDED" }));
    await Promise.all([a.ask(), b.ask()]);
    await pg`UPDATE trades SET user_id = ${theirs.userId} WHERE id = ${t.id}`;
    expect(await Promise.all([a.ask(), b.ask()])).toEqual([200, 200]);
    // Many at once, each to its own.
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).ask({ "cache-control": "no-cache" })));
  });

  it("reads the journal again once a day, however alike the versions look", async () => {
    await mine.createTrade(trade());
    const tab = new Tab(mine);
    await tab.ask();
    const whole = vi.spyOn(mine.constructor.prototype as Storage, "listTradesMarked");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 23 * 3_600_000);
    try {
      expect(await tab.ask()).toBe(304);
      expect(whole).toHaveBeenCalledTimes(0);
      clock.mockReturnValue(now + 25 * 3_600_000);
      expect(await tab.ask()).toBe(304);
      expect(whole).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
      whole.mockRestore();
    }
  });

  it("never misses a write among many made while tabs keep asking", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push((await mine.createTrade(trade({ symbol: `T${i}` }))).id);
    const read = async (tag: string) => {
      const res = await new Promise<IncomingMessage>((ok, no) => get(url, { headers: { "x-user": String(mine.userId), "if-none-match": tag } }, ok).on("error", no));
      let body = "";
      for await (const part of res.setEncoding("utf8")) body += part;
      return { status: res.statusCode!, tag: String(res.headers.etag), body };
    };
    // The number each trade was last known to be written with, before a tab asks: its list may be newer, never older.
    const written = new Map<number, number>();
    let writing = true;
    const writer = async (n: number) => {
      for (let i = 1; i <= 60; i++) {
        const id = ids[(i + n) % 3 + n * 3];
        await pg`UPDATE trades SET exit_price = ${i} WHERE id = ${id}`;
        written.set(id, i);
      }
    };
    const tab = async () => {
      let [tag, body] = ["", "[]"];
      for (let more = 1; more >= 0; more -= writing ? 0 : 1) {
        const floor = new Map(written);
        const r = await read(tag);
        if (r.status === 200) [tag, body] = [r.tag, r.body];
        const list = new Map((JSON.parse(body) as any[]).map((t) => [t.id, t.exitPrice]));
        floor.forEach((i, id) => expect(list.get(id)).toBeGreaterThanOrEqual(i));
      }
    };
    const tabs = Promise.all(Array.from({ length: 6 }, tab));
    await Promise.all([writer(0), writer(1)]);
    writing = false;
    await tabs;
  }, 30_000);

  it("tells an empty journal from one that was emptied", async () => {
    const { accounts, storageFor } = await import("../server/storage");
    const s = storageFor((await accounts.create({ googleSub: `te-${Date.now()}`, email: `te-${Date.now()}@x.test` })).id);
    const tab = new Tab(s);
    expect(await tab.ask()).toBe(200);
    const t = await s.createTrade(trade());
    expect(await tab.ask()).toBe(200);
    await s.deleteTrade(t.id);
    expect(await tab.ask()).toBe(200);
    expect(tab.body).toBe("[]");
  });
});

describe.skipIf(!DB)("the trades still to be played again", () => {
  it("are the ones the whole journal would have given", async () => {
    const { accounts, storageFor } = await import("../server/storage");
    const { wanted } = await import("../server/placement");
    const s = storageFor((await accounts.create({ googleSub: `tr-${Date.now()}`, email: `tr-${Date.now()}@x.test` })).id);
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    const at = (ms: number) => new Date(now - ms).toISOString();
    const DAY = 86_400_000;
    const v = REPLAY_VERSION;
    const facts = { v, bar: 300, how: "stop", T: 2, held: -1, mfe: 0.5, mae: 1, mins: 12.5, w: STOP_WIDTHS.map(() => -1), be: BREAKEVEN_AT.map(() => 0.5), after: null, run24: 1.2, pos: 0.4, swing: true };
    const none = (iso: string, ver = v) => JSON.stringify({ v: ver, none: iso });
    const replays = [
      null, "", "{}", "not json", JSON.stringify(facts), JSON.stringify(facts).slice(0, -5), JSON.stringify({ ...facts, v: v + 1 }), JSON.stringify({ ...facts, v: v * 10 + 1 }),
      JSON.stringify({ ...facts, w: facts.w.slice(1) }), JSON.stringify({ ...facts, be: [...facts.be, 1] }), JSON.stringify({ ...facts, w: [] }), JSON.stringify({ ...facts, w: undefined }), JSON.stringify({ ...facts, after: 1.5, swing: null }),
      none(at(DAY - 1)), none(at(DAY)), none(at(DAY + 1)), none(at(0)), none(at(-DAY)), none(at(0), v + 1), none(""), none("whenever"), JSON.stringify({ none: at(0), v }),
    ];
    const closed = { status: "closed", exitPrice: 110, exitTime: "2026-08-03T10:30:00.000Z" };
    const kinds = [closed, { ...closed, paper: true }, { ...closed, exitPrice: null }, { ...closed, initialStop: null }, { ...closed, contract: "NQU6" }, { ...closed, contract: " " }, { status: "open" }, { status: "pending" }, { status: "cancelled" }];
    for (const k of kinds) for (const r of replays) await s.setReplay((await s.createTrade(trade(k))).id, r as any);
    const ids = (ts: { id: number }[]) => ts.map((t) => t.id).sort((x, y) => x - y);
    const old = (await s.listTrades()).filter((t) => wanted(t, now));
    const read = await s.listTradesToReplay(at(DAY));
    expect(ids(read.filter((t) => wanted(t, now)))).toEqual(ids(old));
    expect(old.length).toBeGreaterThan(20);
    // And the settled ones do not leave the database.
    expect(read.some((t) => parseReplay(t.replay))).toBe(false);
    expect(read.some((t) => t.replay === none(at(0)))).toBe(false);
  }, 60_000);
});
