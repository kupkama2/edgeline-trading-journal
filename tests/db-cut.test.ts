import { afterAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import postgres from "postgres";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { isTypesFetchCut } from "../server/db-cut";

/**
 * A database connection that is cut does not take the server with it, or leave it answering 500 for good.
 *
 * The faults sit in the libraries, on paths the server takes at its start and again whenever a connection is made
 * anew. Each test stands between the client and the database, as a wire that can be cut.
 */
const DB = process.env.DATABASE_URL;

/** A wire to the database. `refuse` cuts whoever calls, `cutOn` cuts each connection that sends that text (`cutAll`: every one there is; `gently`: closed in the ordinary way, not reset), `cutAfter` after so many bytes of answer. */
function wire() {
  const to = new URL(DB!);
  const state = { refuse: false, cutOn: "", cutAll: false, gently: false, cutAfter: Infinity, answered: 0, sent: "", port: 0, close: () => {} };
  const socks = new Set<net.Socket>();
  const server = net.createServer((c) => {
    if (state.refuse) return void c.destroy();
    const up = net.connect(Number(to.port || 5432), to.hostname);
    socks.add(c).add(up);
    // As a database that went away does it: a reset, which the client hears as an error.
    const cut = () => (c.resetAndDestroy(), up.destroy());
    c.on("data", (d) => {
      const text = d.toString("latin1");
      state.sent += text;
      if (state.cutOn && text.includes(state.cutOn)) return void (state.cutAll ? socks.forEach((x) => (state.gently ? x.destroy() : x.resetAndDestroy())) : cut());
      up.write(d);
    });
    up.on("data", (d) => {
      state.answered += d.length;
      if (state.answered > state.cutAfter) return void cut();
      c.write(d);
    });
    for (const [a, b] of [[c, up], [up, c]] as const) a.on("error", () => {}).on("close", () => (socks.delete(a), b.destroy()));
  });
  state.close = () => (socks.forEach((s) => s.destroy()), server.close());
  return new Promise<typeof state>((resolve) =>
    server.listen(0, "127.0.0.1", () => ((state.port = (server.address() as net.AddressInfo).port), resolve(state))),
  );
}
const through = (port: number) => {
  const u = new URL(DB!);
  u.hostname = "127.0.0.1";
  u.port = String(port);
  return u.toString();
};
/** The child process (tests/setup/db-cut-child.ts): how it ended and what it said. */
const child = (...args: string[]) => run("db-cut-child", DB, ...args);
const run = (file: string, db: string | undefined, ...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx", path.resolve(import.meta.dirname, `setup/${file}.ts`), ...args], { env: { ...process.env, DATABASE_URL: db }, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out }));
  });

describe("the driver's own question on a new connection", () => {
  it("is told from everything else by its text, and an answer from Postgres itself is not a cut", () => {
    const query = "\n      select b.oid, b.typarray\n      from pg_catalog.pg_type a\n";
    expect(isTypesFetchCut(Object.assign(new Error("read ECONNRESET"), { query }))).toBe(true);
    expect(isTypesFetchCut(Object.assign(new Error("permission denied"), { query, name: "PostgresError" }))).toBe(false);
    expect(isTypesFetchCut(Object.assign(new Error("read ECONNRESET"), { query: "SELECT * FROM trades" }))).toBe(false);
    expect(isTypesFetchCut(new Error("read ECONNRESET"))).toBe(false);
    expect(isTypesFetchCut(null)).toBe(false);
  });
});

describe.skipIf(!DB)("a cut database connection", () => {
  const wires: { close: () => void }[] = [];
  const cutWire = async () => {
    const w = await wire();
    wires.push(w);
    return w;
  };
  afterAll(() => wires.forEach((w) => w.close()));

  it("cut while a new connection asks for the array types: the server stays up, and without the guard it ends", async () => {
    const w = await cutWire();
    w.cutOn = "pg_catalog.pg_type";
    const [guarded, bare] = await Promise.all([child(through(w.port), "guarded", "cut"), child(through(w.port), "bare", "cut")]);
    expect(guarded).toEqual({ code: 0, out: "rejected\nalive\n" });
    // The fault itself, so this test cannot pass for no reason: the same cut ends a process that has no guard.
    expect(bare.code).not.toBe(0);
    expect(bare.out).not.toContain("alive");
  }, 30_000);

  it("a caller's own query cut at that moment and heard by nobody still ends the server", async () => {
    const w = await cutWire();
    w.cutOn = "pg_catalog.pg_type";
    const unheard = await child(through(w.port), "guarded", "unheard");
    expect(unheard.code).toBe(1);
    expect(unheard.out).not.toContain("alive");
  }, 30_000);

  it("any other unhandled rejection ends the server as before", async () => {
    const other = await child("-", "guarded", "other");
    expect(other.code).not.toBe(0);
    expect(other.out).not.toContain("alive");
  }, 30_000);

  it("the first query on a connection made again after a cut mid-answer has only its own rows", async () => {
    const { SQL_OPTIONS } = await import("../server/db");
    const w = await cutWire();
    const sql = postgres(through(w.port), { ...SQL_OPTIONS, max: 1 });
    await sql`SELECT 1`;
    // Enough rows that the answer comes in several pieces, and the wire is cut after the first of them.
    w.cutAfter = w.answered + 20_000;
    await expect(sql`SELECT g, repeat('x', 200) AS pad FROM generate_series(1, 2000) g`).rejects.toThrow();
    w.cutAfter = Infinity;
    // Once the driver has seen the connection close: a query asked in the very moment of the failure is another matter.
    await new Promise((r) => setTimeout(r, 200));
    const rows = await sql`SELECT g FROM generate_series(1, 3) g`;
    expect(Array.from(rows)).toEqual([{ g: 1 }, { g: 2 }, { g: 3 }]);
    await sql.end();
  }, 30_000);

  it("cut while Propr's lock is asked for, or held by work under way: the server stays up", async () => {
    const cut = async (what: "lock" | "work", gently: boolean) => {
      const w = await cutWire();
      Object.assign(w, { cutOn: what === "lock" ? "pg_try_advisory_xact_lock" : "cut every wire", cutAll: true, gently });
      return run("lock-cut-child", through(w.port), what);
    };
    // One after another: they ask for the same lock.
    const ends = [await cut("lock", false), await cut("lock", true), await cut("work", false), await cut("work", true)];
    const [lock, work] = ["rejected", "ended: done"].map((x) => ({ code: 0, out: `${x}\nalive\n` }));
    expect(ends).toEqual([lock, lock, work, work]);
  }, 30_000);

  it("a session read that failed while the database was away works once it is back", async () => {
    const { sessionStoreClass } = await import("../server/auth");
    const w = await cutWire();
    const Store = sessionStoreClass(connectPgSimple(session));
    const store = new Store({ conString: through(w.port), tableName: "user_sessions", createTableIfMissing: true, disableTouch: true, pruneSessionInterval: false, errorLog: () => {} });
    const read = () => new Promise<unknown>((resolve) => store.get("nobody-has-this-session", (err) => resolve(err ?? null)));
    w.refuse = true;
    expect(await read()).toBeInstanceOf(Error);
    w.refuse = false;
    expect(await read()).toBeNull();
    // And the look that worked is kept: the table is not looked for again.
    const looks = w.sent.split("to_regclass").length;
    expect(await read()).toBeNull();
    expect(w.sent.split("to_regclass").length).toBe(looks);
    await store.close();
  }, 30_000);
});
