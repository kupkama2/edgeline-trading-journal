import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import session from "express-session";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";

/**
 * The doors a stranger can knock on before anything knows who they are:
 * how much of a body is read, what the demo's entrance does to a session
 * that is already somebody's, and what happens to a socket that asks to be
 * upgraded to something this server does not speak.
 */
const DB = process.env.DATABASE_URL;

describe("how much of a request's body is read", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    const { bodyParser } = await import("../server/body");
    const app = express();
    app.use(bodyParser);
    app.post(/.*/, (req, res) => res.json({ got: JSON.stringify(req.body ?? null).length }));
    app.use((err: any, _req: any, res: any, _next: any) => res.status(err.status ?? 500).json({ message: err.message }));
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => new Promise<void>((r) => server.close(() => r())));

  const post = (path: string, bytes: number) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ blob: "x".repeat(bytes) }) });

  it("a form's worth everywhere, and more only where something large is the point", async () => {
    const MB = 1024 * 1024;
    // An ordinary route: a note, a setting, a fill.
    expect((await post("/api/prefs", 1000)).status).toBe(200);
    expect((await post("/api/prefs", MB)).status).toBe(413);
    expect((await post("/api/trades/7/fills", MB)).status).toBe(413);
    expect((await post("/api/logout", MB)).status).toBe(413);
    // A screenshot, an export, an import, a conversation.
    for (const path of ["/api/trades/7/images", "/api/parse-screenshot", "/api/sigil/upload", "/api/sigil/seed", "/api/trades/import-csv", "/api/trades", "/api/chat"]) {
      expect([path, (await post(path, 3 * MB)).status]).toEqual([path, 200]);
    }
    // And those have a ceiling too.
    expect((await post("/api/parse-screenshot", 26 * MB)).status).toBe(413);
  });
});

describe.skipIf(!DB)("the demo's door and a session that is already somebody's", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    // No venue: the demo journal is walked from stand-in prices.
    process.env.HYPERLIQUID_BASE = "http://127.0.0.1:9";
    process.env.DEMO = "on";
    const { initSchema } = await import("../server/storage");
    await initSchema();
    const { registerDemoDoor } = await import("../server/demo");
    const app = express();
    app.use(session({ secret: "door-test-secret", resave: false, saveUninitialized: false }));
    app.get("/as/:id", (req, res) => {
      req.session.userId = Number(req.params.id);
      res.end("ok");
    });
    registerDemoDoor(app);
    app.get("/who", (req, res) => res.json({ userId: req.session.userId ?? null, demo: req.session.demo ?? null, sid: req.sessionID }));
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  }, 120_000);
  afterAll(async () => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
  const get = (path: string, cookie = "") => fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });

  it("does not sign someone out of their own journal for following a demo link", async () => {
    const mine = cookieOf(await get("/as/424242"));
    const door = await get("/demo?to=stats", mine);
    expect(door.status).toBe(302);
    expect(door.headers.get("location")).toBe("/#/stats");
    expect(door.headers.get("set-cookie")).toBeNull();
    expect(await (await get("/who", mine)).json()).toMatchObject({ userId: 424242, demo: null });
  }, 120_000);

  it("lets a visitor in once, and does not start another session each time they come back", async () => {
    const first = await get("/demo");
    expect(first.status).toBe(302);
    const visitor = cookieOf(first);
    const who = await (await get("/who", visitor)).json();
    expect(who.demo).toBe(true);
    const again = await get("/demo?to=screener", visitor);
    expect(again.headers.get("location")).toBe("/#/screener");
    expect(await (await get("/who", visitor)).json()).toMatchObject({ userId: who.userId, demo: true, sid: who.sid });
  }, 120_000);
});

describe.skipIf(!DB)("a socket asking for an upgrade this server does not speak", () => {
  const servers: Server[] = [];
  /** Sockets the stand-in listener was handed and kept, closed when the tests are done. */
  const held: { destroy(): void }[] = [];
  const serve = async (alsoAnswers: boolean) => {
    const { attachRelay } = await import("../server/relay");
    const server = createServer((_req, res) => res.end("ok"));
    attachRelay(server);
    // As in development, where the page's hot-reload socket has a listener of its own on the same server.
    if (alsoAnswers) server.on("upgrade", (_req, sock) => void held.push(sock));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return (server.address() as any).port as number;
  };
  afterAll(async () => {
    held.forEach((sock) => sock.destroy());
    for (const s of servers) {
      s.closeAllConnections?.();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  /** Ask for an upgrade on a path and say whether the server hung up before the wait ran out. */
  const closedAfterUpgrade = (port: number, path: string, waitMs = 5000) =>
    new Promise<boolean>((resolve) => {
      const sock = connect(port, "127.0.0.1", () => {
        sock.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
      });
      const t = setTimeout(() => {
        sock.destroy();
        resolve(false);
      }, waitMs);
      sock.on("close", () => {
        clearTimeout(t);
        resolve(true);
      });
      sock.on("error", () => {});
      // Whatever is answered is read and dropped: an unread socket never reports its close.
      sock.resume();
    });

  it("is hung up on where nothing else would answer it", async () => {
    const port = await serve(false);
    expect(await closedAfterUpgrade(port, "/")).toBe(true);
    expect(await closedAfterUpgrade(port, "/anything/else")).toBe(true);
    // The relay's own path with no token is refused and closed, as before.
    expect(await closedAfterUpgrade(port, "/api/relay/ws")).toBe(true);
  }, 20_000);

  it("is left to the other listener where there is one", async () => {
    const port = await serve(true);
    expect(await closedAfterUpgrade(port, "/", 800)).toBe(false);
  });
});
