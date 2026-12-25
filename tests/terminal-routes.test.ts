import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * The terminal against a stub Binance: a plan sent, the orders that leave
 * the server, the journal trade that appears, and the trade following the
 * venue through a fill, a moved stop and a stop-out.
 *
 * The venue is a toy with a book: it hands out order ids, remembers what
 * rests, and lets the test fill an order by hand. Every signed call is
 * checked the way the real one would be.
 */
const DB = process.env.DATABASE_URL;
if (process.env.CI && !DB) throw new Error("DATABASE_URL is required in CI — the terminal tests must run");

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const KEY = "terminalkey0123456789abcdef";
const SECRET = "terminalsecret0123456789abcdef";
const EMAIL = `term-${stamp}@x.test`;
const ACCOUNT = "Binance Testnet";

let venue: Server;
let app: Server;
let base = "";
/** The venue's user-data stream, as a socket the test can speak into. */
let wss: WebSocketServer;
const streamSockets: WebSocket[] = [];
const streamUrls: string[] = [];

/* ------------------------------ the stub venue ------------------------------ */

interface StubOrder {
  orderId: number;
  clientOrderId: string;
  symbol: string;
  side: string;
  positionSide: string;
  type: string;
  status: string;
  price: string;
  stopPrice: string;
  origQty: string;
  executedQty: string;
  avgPrice: string;
  closePosition: boolean;
  reduceOnly: boolean;
  time: number;
  updateTime: number;
}
const orders: StubOrder[] = [];
/** Conditional orders live on the venue's algo endpoints, in their own words. */
const algos: any[] = [];
const ALGO = new Set(["STOP_MARKET", "TAKE_PROFIT_MARKET"]);
/** Everything resting under a tag, plain and conditional. */
const restingFor = (tag: string) => [
  ...orders.filter((o) => o.status === "NEW" && o.clientOrderId.startsWith(tag)),
  ...algos.filter((a) => a.algoStatus === "NEW" && String(a.clientAlgoId).startsWith(tag)),
];
const fills: any[] = [];
const position = { amt: 0, entryPrice: 0 };
/** The tape: flat at 80010 unless a minute is given a spike. */
const spikes = new Map<number, { h: number; l: number }>();
const minuteOf = (ms: number) => Math.floor(ms / 60_000) * 60_000;
function klines(start: number, end: number) {
  const out: any[] = [];
  for (let t = minuteOf(start); t <= end && out.length < 1000; t += 60_000) {
    const s = spikes.get(t);
    out.push([t, "80010", String(s?.h ?? 80012), String(s?.l ?? 80008), "80010", "1", t + 59_999, "0", 0, "0", "0", "0"]);
  }
  return out;
}
/** A stand-in for the model: answers the management review from the brief it is given. */
let model: Server;
let modelCalls: string[] = [];
let dual = true;
let nextId = 100;
let nextTid = 5000;
/** Every signed call, in order: method, path, params. */
const calls: { method: string; path: string; params: Record<string, string> }[] = [];
/** How many of the next bracket placements the venue refuses. */
let refuseAlgo = 0;
/** How many bracket cancels the venue refuses for a reason that says nothing about the order. */
let refuseAlgoCancel = 0;
let fillBeforeCancel = false;

/** The test's hand on the venue: fill an order, and move the position accordingly. */
function fillOrder(orderId: number, price: number, qty?: number) {
  // A conditional order that fires places a plain order of its own; the
  // fills carry that order's id and the algo record points at it.
  const a = algos.find((x) => x.algoId === orderId);
  if (a) {
    const spawned: StubOrder = {
      orderId: nextId++, clientOrderId: "", symbol: a.symbol, side: a.side, positionSide: a.positionSide, type: "MARKET", status: "NEW",
      price: "0", stopPrice: "0", origQty: a.quantity, executedQty: "0", avgPrice: "0", closePosition: a.closePosition, reduceOnly: false,
      time: Date.now(), updateTime: Date.now(),
    };
    orders.push(spawned);
    a.actualOrderId = String(spawned.orderId);
    a.algoStatus = "FINISHED";
    a.triggerTime = Date.now();
    a.updateTime = Date.now();
    return fillOrder(spawned.orderId, price, qty);
  }
  const o = orders.find((x) => x.orderId === orderId)!;
  const q = qty ?? (o.closePosition ? Math.abs(position.amt) : Number(o.origQty));
  o.status = "FILLED";
  o.executedQty = String(q);
  o.avgPrice = String(price);
  o.updateTime = Date.now();
  const sign = o.side === "BUY" ? 1 : -1;
  const before = position.amt;
  position.amt = Number((before + sign * q).toFixed(6));
  if (before === 0) position.entryPrice = price;
  fills.push({
    symbol: o.symbol, id: nextTid++, orderId, side: o.side, positionSide: o.positionSide, price: String(price), qty: String(q),
    realizedPnl: before !== 0 ? String(sign * -1 * (price - position.entryPrice) * q) : "0",
    commission: "0.02", commissionAsset: "USDT", time: Date.now(), buyer: o.side === "BUY", maker: false,
  });
}

function startVenue(): Promise<string> {
  return new Promise((resolve) => {
    venue = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => handle(req, res, body));
    });
    const handle = (req: any, res: any, body: string) => {
      const u = new URL(req.url ?? "/", "http://x");
      const json = (x: unknown, status = 200) => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(x));
      };
      if (u.pathname === "/fapi/v1/exchangeInfo") {
        return json({
          symbols: [
            {
              symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING", contractType: "PERPETUAL", pricePrecision: 1, quantityPrecision: 3,
              filters: [
                { filterType: "PRICE_FILTER", tickSize: "0.10" },
                { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
                { filterType: "MIN_NOTIONAL", notional: "100" },
              ],
            },
          ],
        });
      }
      if (u.pathname === "/api/v3/exchangeInfo") return json({ symbols: [] });
      if (u.pathname === "/fapi/v1/ticker/24hr") return json({ symbol: u.searchParams.get("symbol"), lastPrice: "80010.0", priceChange: "-410.0", priceChangePercent: "-0.51", highPrice: "80900.0", lowPrice: "79500.0", volume: "12345.6", quoteVolume: "987654321.0" });
      if (u.pathname === "/fapi/v1/premiumIndex") return json({ symbol: u.searchParams.get("symbol"), markPrice: "80020.0", indexPrice: "80015.0", lastFundingRate: "0.0001", nextFundingTime: 1793120000000 });
      if (u.pathname === "/fapi/v1/klines") return json(klines(Number(u.searchParams.get("startTime") ?? 0), Number(u.searchParams.get("endTime") ?? Date.now())));

      // The listen key: the API key alone, no signature (USER_STREAM).
      if (u.pathname === "/fapi/v1/listenKey") {
        return req.headers["x-mbx-apikey"] === KEY ? json({ listenKey: "lk-test" }) : json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 401);
      }

      const key = req.headers["x-mbx-apikey"] as string | undefined;
      // Like the algo service: a POST's parameters are read from the body
      // only. Anything left in the query string of a POST is not seen.
      const raw = req.method === "POST" || req.method === "PUT" ? body : u.search.slice(1);
      const sp = new URLSearchParams(raw);
      const sig = sp.get("signature") ?? "";
      const query = raw.replace(/&signature=[0-9a-f]*$/, "");
      const expected = key === KEY ? createHmac("sha256", SECRET).update(query).digest("hex") : "";
      const signed = key === KEY && sig === expected && Math.abs(Number(sp.get("timestamp")) - Date.now()) < 60_000;
      if (!signed) return json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 401);
      sp.delete("signature");
      const params = Object.fromEntries(sp.entries());
      calls.push({ method: req.method ?? "GET", path: u.pathname, params });

      switch (`${req.method} ${u.pathname}`) {
        case "GET /fapi/v2/balance":
          return json([{ asset: "USDT", balance: "10000", availableBalance: "9800" }]);
        case "GET /fapi/v1/positionSide/dual":
          return json({ dualSidePosition: dual });
        case "POST /fapi/v1/positionSide/dual":
          dual = params.dualSidePosition === "true";
          return json({ code: 200, msg: "success" });
        case "POST /fapi/v1/leverage":
          return json({ symbol: params.symbol, leverage: Number(params.leverage), maxNotionalValue: "1000000" });
        case "POST /fapi/v1/order": {
          if (!params.positionSide) return json({ code: -4061, msg: "Order's position side does not match user's setting." }, 400);
          // As the real testnet answers since conditional orders moved.
          if (ALGO.has(params.type)) return json({ code: -4120, msg: "Order type not supported for this endpoint. Please use the Algo Order API endpoints instead." }, 400);
          const o: StubOrder = {
            orderId: nextId++, clientOrderId: params.newClientOrderId ?? `auto${nextId}`, symbol: params.symbol, side: params.side,
            positionSide: params.positionSide, type: params.type, status: "NEW", price: params.price ?? "0", stopPrice: params.stopPrice ?? "0",
            origQty: params.quantity ?? "0", executedQty: "0", avgPrice: "0", closePosition: params.closePosition === "true",
            reduceOnly: params.reduceOnly === "true", time: Date.now(), updateTime: Date.now(),
          };
          orders.push(o);
          // A market order fills on the spot, at the tape.
          if (o.type === "MARKET") fillOrder(o.orderId, 80010);
          return json(o);
        }
        case "GET /fapi/v1/order": {
          const o = orders.find((x) => x.orderId === Number(params.orderId));
          return o ? json(o) : json({ code: -2013, msg: "Order does not exist." }, 400);
        }
        case "DELETE /fapi/v1/order": {
          const o = orders.find((x) => x.orderId === Number(params.orderId));
          if (!o) return json({ code: -2011, msg: "Unknown order sent." }, 400);
          if (fillBeforeCancel) {
            // Filled in the moment before the cancel reached it: the venue no longer has it to cancel.
            fillBeforeCancel = false;
            fillOrder(o.orderId, Number(o.price));
            return json({ code: -2011, msg: "Unknown order sent." }, 400);
          }
          o.status = "CANCELED";
          return json(o);
        }
        case "GET /fapi/v1/openOrders":
          return json(orders.filter((o) => o.status === "NEW" && (!params.symbol || o.symbol === params.symbol)));
        case "POST /fapi/v1/algoOrder": {
          // As the venue answers: algoType is mandatory, and the record comes
          // back in its own words (orderType, algoStatus, createTime, actualOrderId).
          if (refuseAlgo > 0) {
            refuseAlgo -= 1;
            return json({ code: -2021, msg: "Order would immediately trigger." }, 400);
          }
          if (params.algoType !== "CONDITIONAL") return json({ code: -1102, msg: "Mandatory parameter 'algotype' was not sent, was empty/null, or malformed." }, 400);
          if (!ALGO.has(params.type)) return json({ code: -1116, msg: "Invalid orderType." }, 400);
          if (params.stopPrice || params.newClientOrderId) return json({ code: -1104, msg: "Not all sent parameters were read." }, 400);
          if (params.reduceOnly) return json({ code: -4119, msg: "reduceOnly cannot be sent in hedge mode." }, 400);
          // A close-position bracket needs a position to close — the venue's -4509.
          if (params.closePosition === "true" && Math.abs(position.amt) < 1e-12)
            return json({ code: -4509, msg: "Time in Force (TIF) GTE can only be used with open positions. Please ensure that positions are available." }, 400);
          const a = {
            algoId: nextId++, clientAlgoId: params.clientAlgoId ?? `algo${nextId}`, symbol: params.symbol, side: params.side, positionSide: params.positionSide,
            orderType: params.type, algoType: "CONDITIONAL", algoStatus: "NEW", quantity: params.quantity ?? "0", triggerPrice: params.triggerPrice,
            closePosition: params.closePosition === "true", workingType: params.workingType, createTime: Date.now(), updateTime: Date.now(), triggerTime: 0,
            actualOrderId: "" as string,
          };
          algos.push(a);
          return json(a);
        }
        case "GET /fapi/v1/algoOrder": {
          const a = algos.find((x) => x.algoId === Number(params.algoId));
          return a ? json(a) : json({ code: -2013, msg: "Order does not exist." }, 400);
        }
        case "DELETE /fapi/v1/algoOrder": {
          const a = algos.find((x) => x.algoId === Number(params.algoId));
          if (refuseAlgoCancel > 0) {
            refuseAlgoCancel -= 1;
            return json({ code: -1021, msg: "Timestamp for this request is outside of the recvWindow." }, 400);
          }
          if (!a) return json({ code: -2011, msg: "Unknown order sent." }, 400);
          a.algoStatus = "CANCELED";
          return json(a);
        }
        case "GET /fapi/v1/openAlgoOrders":
          return json(algos.filter((a) => a.algoStatus === "NEW" && (!params.symbol || a.symbol === params.symbol)));
        case "GET /fapi/v2/positionRisk":
          return json([
            { symbol: "BTCUSDT", positionSide: "LONG", positionAmt: String(position.amt), entryPrice: String(position.entryPrice), markPrice: "80020", unRealizedProfit: "1.5", leverage: "5", liquidationPrice: "0" },
            { symbol: "BTCUSDT", positionSide: "SHORT", positionAmt: "0", entryPrice: "0", markPrice: "80020", unRealizedProfit: "0", leverage: "5", liquidationPrice: "0" },
          ]);
        case "GET /fapi/v1/userTrades":
          return json(fills.filter((f) => f.symbol === params.symbol && f.time >= Number(params.startTime ?? 0)));
        case "GET /sapi/v1/account/apiRestrictions":
          return json({ enableReading: true, enableFutures: true, ipRestrict: true });
        default:
          return json({ code: -1121, msg: "Invalid symbol." }, 400);
      }
    };
    venue.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(venue.address() as any).port}`));
  });
}

const send = (method: string, path: string, body?: unknown, as?: { userId: number; email: string }) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(as ? { "x-test-user": String(as.userId), "x-test-email": as.email } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = (path: string) => send("GET", path).then((x) => x.json());

let store: any;
let me: { userId: number; email: string };
let stranger: { userId: number; email: string };

describe.skipIf(!DB)("the terminal against a stub venue", () => {
  beforeAll(async () => {
    const stub = await startVenue();
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    wss.on("connection", (socket, req) => {
      streamSockets.push(socket);
      streamUrls.push(req.url ?? "");
    });
    await new Promise<void>((r) => wss.once("listening", r));
    process.env.BINANCE_TESTNET_FUTURES_WS = `ws://127.0.0.1:${(wss.address() as any).port}`;
    process.env.BINANCE_FUTURES_WS = process.env.BINANCE_TESTNET_FUTURES_WS;
    process.env.BINANCE_BASE = stub;
    process.env.BINANCE_FUTURES_BASE = stub;
    process.env.BINANCE_TESTNET_FUTURES_BASE = stub;
    process.env.BINANCE_ARCHIVE_BASE = stub;
    process.env.BINANCE_LISTING_BASE = stub;
    process.env.HYPERLIQUID_BASE = stub;
    process.env.SESSION_SECRET = `test-${stamp}-session-secret-long-enough`;
    process.env.TERMINAL_EMAILS = ` Other@x.test, ${EMAIL.toUpperCase()} `;
    process.env.TERMINAL_PLAN_WATCH_GAP_MS = "0";
    model = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const asked = JSON.parse(body || "{}").messages?.[0]?.content?.map((c: any) => c.text ?? "").join("") ?? "";
        modelCalls.push(asked);
        const reply = /Management cost/.test(asked)
          ? { verdict: "hurt", summary: "You took half off at +0.0R and closed the rest; left alone it reached the target.", lesson: "Let the plan run to its target." }
          : { verdict: "neutral", summary: "Nothing was changed.", lesson: null };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-test", content: [{ type: "text", text: JSON.stringify(reply) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
      });
    });
    await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(model.address() as any).port}`;

    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    const acct = await accounts.create({ googleSub: `term-${stamp}`, email: EMAIL });
    const other = await accounts.create({ googleSub: `term-other-${stamp}`, email: `nobody-${stamp}@x.test` });
    store = storageFor(acct.id);
    me = { userId: acct.id, email: EMAIL };
    stranger = { userId: other.id, email: other.email };
    const { forgetRefusals } = await import("../server/binance");
    forgetRefusals();
    const { ensureCatalogue } = await import("../server/outcomes");
    await ensureCatalogue(true);

    const express = (await import("express")).default;
    const { registerRoutes } = await import("../server/routes");
    const server = express();
    server.use(express.json({ limit: "25mb" }));
    server.use((req, _res, next) => {
      const id = Number(req.header("x-test-user") ?? me.userId);
      (req as any).userId = id;
      // The owner is the one the tests act as; the stranger is not.
      (req as any).account = { id, email: req.header("x-test-email") ?? me.email, isOwner: !req.header("x-test-email") };
      next();
    });
    app = createServer(server);
    await registerRoutes(app, server);
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(app.address() as any).port}`;
  });

  afterAll(async () => {
    const { stopTerminalWatch } = await import("../server/terminal");
    stopTerminalWatch();
    for (const sock of streamSockets) sock.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
    const shut = (x: Server | undefined) => new Promise<void>((r) => (x ? x.close(() => r()) : r()));
    await shut(venue);
    await shut(model);
    await shut(app);
  });

  /** Poll until `check` holds, or fail with what was last seen. */
  async function waitFor<T>(check: () => Promise<T>, ok: (v: T) => boolean, ms = 4_000): Promise<T> {
    const until = Date.now() + ms;
    let last: T;
    do {
      last = await check();
      if (ok(last)) return last;
      await new Promise((r) => setTimeout(r, 50));
    } while (Date.now() < until);
    return last;
  }

  const fees = { name: ACCOUNT, feeMode: "percent", makerFee: 0.02, takerFee: 0.05 };

  it("does not exist for anyone not on the list", async () => {
    const r = await send("GET", "/api/terminal/status", undefined, stranger);
    expect(r.status).toBe(404);
    const s = await send("POST", "/api/terminal/send", { account: ACCOUNT, plan: {} }, stranger);
    expect(s.status).toBe(404);
  });

  it("keeps a testnet key as a trading key once the testnet has accepted it", async () => {
    const bad = await send("PUT", "/api/account-settings", { ...fees, binanceKey: "wrongkey0123456789abcdef", binanceSecret: SECRET, binanceEnv: "testnet" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toMatch(/testnet did not accept/);

    const ok = await send("PUT", "/api/account-settings", { ...fees, binanceKey: KEY, binanceSecret: SECRET, binanceEnv: "testnet" });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toMatchObject({ binanceEnv: "testnet", binanceTrade: true, binanceKeyHint: `…${KEY.slice(-4)}` });
    expect(body.binanceSecret).toBeUndefined();
    expect(body.binanceKey).toBeUndefined();
  });

  it("opens a user-data stream for the trading account, with the listen key it was given", async () => {
    const { startTerminalWatch } = await import("../server/terminal");
    startTerminalWatch(600_000);
    const n = await waitFor(async () => streamSockets.length, (x) => x >= 1);
    expect(n).toBe(1);
    expect(streamUrls[0]).toBe("/private/ws?listenKey=lk-test");
  });

  it("reports the account, its host, hedge mode and balance", async () => {
    const s = await get("/api/terminal/status");
    expect(s.enabled).toBe(true);
    expect(s.accounts).toHaveLength(1);
    expect(s.accounts[0]).toMatchObject({ name: ACCOUNT, env: "testnet", host: "127.0.0.1", hedgeMode: true, ipLocked: null });
    expect(s.accounts[0].balance).toMatchObject({ asset: "USDT", available: 9800 });
  });

  it("refuses to send into one-way mode, and can switch the account over", async () => {
    dual = false;
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 80000, stop: 79000, targets: [82500], riskDollars: 50, leverage: 5 },
    });
    expect(r.status).toBe(409);
    expect(calls.some((c) => c.path === "/fapi/v1/order")).toBe(false);
    const sw = await send("POST", "/api/terminal/hedge-mode", { account: ACCOUNT });
    expect((await sw.json()).hedgeMode).toBe(true);
    expect(dual).toBe(true);
  });

  it("refuses a plan the venue's rules would refuse, before anything is sent", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 80000, stop: 81000, targets: [], riskDollars: 50, leverage: 5 },
    });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/stop has to be below/);
    expect(calls.some((c) => c.path === "/fapi/v1/order")).toBe(false);
  });

  let tradeId = 0;
  let ref: any;

  it("sends a limit plan: leverage and the entry only, with the brackets waiting for the fill", async () => {
    calls.length = 0;
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 80000, stop: 79000, targets: [82500], riskDollars: 50, leverage: 7 },
    });
    expect(r.status).toBe(201);
    const body = await r.json();
    tradeId = body.trade.id;
    ref = body.placed;
    expect(body.refused).toEqual([]);
    expect(body.sized.qty).toBe("0.050");

    const writes = calls.filter((c) => c.method === "POST");
    // Nothing to protect yet: the entry rests alone, the brackets wait on the record.
    expect(writes.map((c) => c.path)).toEqual(["/fapi/v1/leverage", "/fapi/v1/order"]);
    expect(writes[0].params).toMatchObject({ symbol: "BTCUSDT", leverage: "7" });
    expect(writes[1].params).toMatchObject({ type: "LIMIT", side: "BUY", positionSide: "LONG", price: "80000.0", quantity: "0.050", timeInForce: "GTC" });
    expect(writes[1].params.newClientOrderId).toBe(`${ref.tag}-e`);
    expect(ref.armOnFill.stop).toMatchObject({ type: "STOP_MARKET", side: "SELL", positionSide: "LONG", stopPrice: "79000.0", closePosition: "true" });
    expect(ref.armOnFill.targets).toHaveLength(1);

    const t = await store.getTrade(tradeId);
    expect(t).toMatchObject({ symbol: "BTC", direction: "long", size: 0.05, entryPrice: 80000, initialStop: 79000, initialTarget: 82500, status: "pending", account: ACCOUNT, entryType: "limit" });
    expect(ref).toMatchObject({ symbol: "BTCUSDT", positionSide: "LONG", leverage: 7, unprotected: false, stopOrderId: null, targetOrderIds: [] });
    expect(ref.entryOrderId).toBe(orders.find((o) => o.type === "LIMIT")!.orderId);

    const log = await get("/api/terminal/log");
    expect(log.map((l: any) => l.action)).toEqual(expect.arrayContaining(["leverage", "send", "journal"]));
    expect(log.every((l: any) => l.ok)).toBe(true);
  });

  it("leaves a resting trade resting, then opens it at the fill and arms the brackets the moment it fills", async () => {
    let r = await send("POST", "/api/terminal/reconcile", {});
    expect((await r.json()).checked).toEqual([{ id: tradeId, status: "pending" }]);
    expect(algos).toHaveLength(0);

    fillOrder(ref.entryOrderId, 79995);
    calls.length = 0;
    r = await send("POST", "/api/terminal/reconcile", {});
    expect((await r.json()).checked).toEqual([{ id: tradeId, status: "open" }]);
    const t = await store.getTrade(tradeId);
    expect(t.status).toBe("open");
    expect(t.entryPrice).toBe(79995);
    expect(t.size).toBe(0.05);
    expect(t.fees).toBeCloseTo(0.02);
    // The brackets went on in the venue's words, in the same pass that saw the fill.
    const armed = calls.filter((c) => c.method === "POST" && c.path === "/fapi/v1/algoOrder");
    expect(armed.map((c) => c.params.type)).toEqual(["STOP_MARKET", "TAKE_PROFIT_MARKET"]);
    expect(armed[0].params).toMatchObject({ algoType: "CONDITIONAL", side: "SELL", positionSide: "LONG", triggerPrice: "79000.0", closePosition: "true", clientAlgoId: `${ref.tag}-s` });
    expect(armed[0].params.stopPrice).toBeUndefined();
    expect(armed[1].params).toMatchObject({ triggerPrice: "82500.0", closePosition: "true" });
    ref = JSON.parse(t.terminal);
    expect(ref.armOnFill).toBeUndefined();
    expect(ref.unprotected).toBe(false);
    expect(ref.stopOrderId).toBe(algos.find((a) => a.orderType === "STOP_MARKET")!.algoId);
    expect(ref.targetOrderIds).toHaveLength(1);
    const log = await get("/api/terminal/log");
    expect(log.some((l: any) => l.action === "arm-brackets" && l.ok)).toBe(true);
    // Both brackets rest on the book: the next pass does not ask after either one by id.
    calls.length = 0;
    await send("POST", "/api/terminal/reconcile", {});
    expect(calls.filter((c) => c.method === "GET" && c.path === "/fapi/v1/algoOrder")).toHaveLength(0);
  });

  it("moves the stop by replacing the resting order, and writes the move to the stop log", async () => {
    calls.length = 0;
    const oldStop = ref.stopOrderId;
    const r = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79600.04 });
    expect(r.status).toBe(200);
    const body = await r.json();
    // The mark is read for the record first; what moves money is the old bracket off and the new one on.
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE /fapi/v1/algoOrder", "POST /fapi/v1/algoOrder"]);
    expect(writes[0].params.algoId).toBe(String(oldStop));
    expect(writes[1].params).toMatchObject({ type: "STOP_MARKET", triggerPrice: "79600.0", closePosition: "true", positionSide: "LONG" });
    expect(algos.find((a) => a.algoId === oldStop)!.algoStatus).toBe("CANCELED");
    const nextRef = JSON.parse(body.trade.terminal);
    expect(nextRef.stopOrderId).toBe(body.order.orderId);
    expect(nextRef.stopOrderId).not.toBe(oldStop);
    expect(JSON.parse(body.trade.stopMoves)).toMatchObject([{ price: 79600, note: "terminal" }]);
    expect(nextRef.moves).toMatchObject([{ kind: "stop", from: 79000, to: 79600 }]);
    ref = nextRef;
  });

  it("moves the target the same way, and remembers what it was", async () => {
    const r = await send("POST", `/api/terminal/trades/${tradeId}/target`, { price: 83000 });
    expect(r.status).toBe(200);
    const body = await r.json();
    const nextRef = JSON.parse(body.trade.terminal);
    expect(nextRef.targetOrderIds).toEqual([body.order.orderId]);
    expect(nextRef.moves.at(-1)).toMatchObject({ kind: "target", from: 82500, to: 83000 });
    // The plan as drawn stays the plan.
    expect(body.trade.initialTarget).toBe(82500);
    ref = nextRef;
  });

  it("flags a trade whose stop stopped resting, without touching the plan", async () => {
    algos.find((a) => a.algoId === ref.stopOrderId)!.algoStatus = "CANCELED";
    await send("POST", "/api/terminal/reconcile", {});
    const t = await store.getTrade(tradeId);
    expect(JSON.parse(t.terminal).unprotected).toBe(true);
    expect(t.initialStop).toBe(79000);
    // Put one back.
    const r = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79600 });
    ref = JSON.parse((await r.json()).trade.terminal);
    expect(ref.unprotected).toBe(false);
  });

  it("refuses a stop on the wrong side of the mark before anything comes off the book", async () => {
    calls.length = 0;
    // The mark is 80020 on the stub: a long's stop above it would trigger at once.
    const r = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 80500 });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/losing side of the mark/);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(algos.find((a) => a.algoId === ref.stopOrderId)!.algoStatus).toBe("NEW");
    const t = await send("POST", `/api/terminal/trades/${tradeId}/target`, { price: 79000 });
    expect(t.status).toBe(400);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("puts the old stop back when the venue refuses the new one, and says so when it cannot", async () => {
    const oldStop = ref.stopOrderId;
    // The new stop is refused after the old one is off: the old price goes back on.
    refuseAlgo = 1;
    const r = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79700 });
    expect(r.status).toBeGreaterThanOrEqual(400);
    let now = JSON.parse((await store.getTrade(tradeId)).terminal);
    expect(now.stopOrderId).not.toBe(oldStop);
    expect(now.unprotected).toBe(false);
    const back = algos.find((a) => a.algoId === now.stopOrderId)!;
    expect(back).toMatchObject({ algoStatus: "NEW", orderType: "STOP_MARKET", triggerPrice: "79600.0" });
    // Refused twice, nothing rests: the record says the position has no stop.
    refuseAlgo = 2;
    const r2 = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79700 });
    expect(r2.status).toBeGreaterThanOrEqual(400);
    now = JSON.parse((await store.getTrade(tradeId)).terminal);
    expect(now).toMatchObject({ stopOrderId: null, unprotected: true });
    // Put one back for what follows.
    const ok = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79600 });
    expect(ok.status).toBe(200);
    ref = JSON.parse((await ok.json()).trade.terminal);
    expect(ref.unprotected).toBe(false);
  });

  it("keeps the old stop on record when the venue would not take it off, and puts no second one on", async () => {
    const before = JSON.parse((await store.getTrade(tradeId)).terminal);
    calls.length = 0;
    refuseAlgoCancel = 1;
    const r = await send("POST", `/api/terminal/trades/${tradeId}/stop`, { price: 79700 });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(algos.find((a) => a.algoId === before.stopOrderId)!.algoStatus).toBe("NEW");
    expect(JSON.parse((await store.getTrade(tradeId)).terminal)).toMatchObject({ stopOrderId: before.stopOrderId, unprotected: false });
  });

  it("does not take one 'no such order' as the end of a bracket", async () => {
    // The venue's lookup can not know an order for a beat. Taken as final, the fills of the order the stop later
    // fired into were read as a close by hand; so it is noted, asked again, and forgotten when the order shows.
    const stop = algos.find((a) => a.algoId === ref.stopOrderId)!;
    const at = algos.indexOf(stop);
    algos.splice(at, 1);
    await send("POST", "/api/terminal/reconcile", {});
    const doubted = JSON.parse((await store.getTrade(tradeId)).terminal).bracketFate?.[String(stop.algoId)];
    expect(doubted).toMatchObject({ missAt: expect.any(Number), askedAt: expect.any(Number) });
    expect(doubted.gone).toBeUndefined();
    // Asked a moment later, it is not asked about again yet.
    const asks = () => calls.filter((c) => c.method === "GET" && c.path === "/fapi/v1/algoOrder" && Number(c.params.algoId) === stop.algoId).length;
    const before = asks();
    await send("POST", "/api/terminal/reconcile", {});
    expect(asks()).toBe(before);
    algos.splice(at, 0, stop);
    await send("POST", "/api/terminal/reconcile", {});
    const back = JSON.parse((await store.getTrade(tradeId)).terminal);
    expect(back.bracketFate?.[String(stop.algoId)]).toBeUndefined();
    expect(back.unprotected).toBe(false);
  });

  it("closes the trade at the stop's fill once the position side is flat", async () => {
    fillOrder(ref.stopOrderId, 79598);
    expect(position.amt).toBe(0);
    const r = await send("POST", "/api/terminal/reconcile", {});
    expect((await r.json()).checked).toEqual([{ id: tradeId, status: "closed" }]);
    const t = await store.getTrade(tradeId);
    expect(t).toMatchObject({ status: "closed", exitPrice: 79598, entryPrice: 79995, initialStop: 79000, initialTarget: 82500, exitReason: "stop" });
    expect(t.exitTime).toBeTruthy();
    expect(t.fees).toBeCloseTo(0.04);
  });

  it("sends a market plan as an open trade, and closes it at market on request", async () => {
    calls.length = 0;
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79500, targets: [], riskDollars: 51, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const body = await r.json();
    const id = body.trade.id;
    expect(body.trade.status).toBe("open");
    // The order it sent says how it was entered.
    expect(body.trade.entryType).toBe("market");
    // Entry first — the venue holds no bracket for a position that does not exist — then the stop, at once.
    expect(calls.filter((c) => c.method === "POST" && /\/fapi\/v1\/(algo)?[oO]rder$/.test(c.path)).map((c) => c.params.type)).toEqual(["MARKET", "STOP_MARKET"]);
    expect(position.amt).toBeCloseTo(0.1);

    calls.length = 0;
    const c = await send("POST", `/api/terminal/trades/${id}/close`, {});
    expect(c.status).toBe(200);
    const closed = (await c.json()).trade;
    const market = calls.find((x) => x.method === "POST" && x.path === "/fapi/v1/order")!;
    expect(market.params).toMatchObject({ type: "MARKET", side: "SELL", positionSide: "LONG", quantity: "0.100" });
    expect(calls.some((x) => x.method === "DELETE")).toBe(true);
    expect(position.amt).toBe(0);
    expect(closed.status).toBe("closed");
    expect(closed.exitPrice).toBe(80010);
    expect(closed.exitReason).toBe("discretion");
  });

  it("writes a scale-out as a partial in the ledger and closes at the last target, as a target", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79000, targets: [80500, 81000], qty: 0.02, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(placed.targetOrderIds).toHaveLength(2);
    fillOrder(placed.targetOrderIds[0], 80500);
    expect(position.amt).toBeCloseTo(0.01);
    await send("POST", "/api/terminal/reconcile", {});
    let t = await store.getTrade(trade.id);
    expect(t.status).toBe("open");
    expect(t.fills).toMatchObject([{ kind: "partial", price: 80500, size: 0.01 }]);
    // Read again: the same fill is not logged twice.
    await send("POST", "/api/terminal/reconcile", {});
    t = await store.getTrade(trade.id);
    expect(t.fills).toHaveLength(1);
    fillOrder(placed.targetOrderIds[1], 81000);
    await send("POST", "/api/terminal/reconcile", {});
    t = await store.getTrade(trade.id);
    expect(t).toMatchObject({ status: "closed", exitPrice: 81000, exitReason: "target", size: 0.02 });
    expect(t.fills).toHaveLength(1);
  });

  it("arms a limit's brackets on the venue's fill event, without being asked", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 79000, stop: 78000, targets: [81000], qty: 0.01, leverage: 2 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(placed.armOnFill).toBeTruthy();
    calls.length = 0;
    fillOrder(placed.entryOrderId, 79000);
    // What the venue says on the stream when a limit fills: nothing here calls /reconcile.
    streamSockets[0].send(JSON.stringify({ e: "ORDER_TRADE_UPDATE", T: Date.now(), E: Date.now(), o: { s: "BTCUSDT", i: placed.entryOrderId, c: `${placed.tag}-e`, x: "TRADE", X: "FILLED", ps: "LONG", l: "0.01", z: "0.01", L: "79000" } }));
    const t = await waitFor(() => store.getTrade(trade.id), (x: any) => x.status === "open" && JSON.parse(x.terminal).stopOrderId != null);
    expect(t.status).toBe("open");
    const ref = JSON.parse(t.terminal);
    expect(ref.armOnFill).toBeUndefined();
    expect(ref.targetOrderIds).toHaveLength(1);
    expect(calls.filter((c) => c.method === "POST" && c.path === "/fapi/v1/algoOrder").map((c) => c.params.type)).toEqual(["STOP_MARKET", "TAKE_PROFIT_MARKET"]);
    // Tidy: flatten it so the later tests start from a flat book.
    await send("POST", `/api/terminal/trades/${trade.id}/close`, {});
    expect(position.amt).toBe(0);
  });

  it("leans on the stream: a light pass asks the venue nothing, and an event on the stream brings a full read", async () => {
    const { reconcileAll, ensureStreams } = await import("../server/terminal");
    // A tracked read-only account gets a stream of its own, opened to the same stub.
    const before = streamSockets.length;
    const r = await send("PUT", "/api/account-settings", { name: "Binance Watched", feeMode: "percent", makerFee: 0, takerFee: 0, binanceKey: KEY, binanceSecret: SECRET, track: true }, me);
    expect(r.status).toBe(200);
    expect((await r.json()).binanceTrade).toBe(false);
    await ensureStreams();
    await waitFor(async () => streamSockets.length, (x) => x >= before + 1);
    expect(streamSockets.length).toBe(before + 1);

    // A trade on, read in full once (the route is a full read).
    const sent = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79500, targets: [82000], riskDollars: 51, leverage: 3 },
    });
    const sentText = await sent.text();
    expect(sent.status, sentText).toBe(201);
    const { trade } = JSON.parse(sentText);
    await send("POST", "/api/terminal/reconcile", {});
    // The timed pass, light: the stream is open and the full read is fresh, so nothing signed leaves.
    calls.length = 0;
    await reconcileAll(store, me.userId, "light");
    expect(calls.map((c) => c.path)).toEqual([]);
    // The venue speaks on the stream: a full read follows within the second.
    streamSockets[0].send(JSON.stringify({ e: "ALGO_UPDATE", T: Date.now(), E: Date.now(), o: { s: "BTCUSDT", aid: 1, X: "NEW" } }));
    // Waited for by name: another call can leave first, and looking then failed the run about once a week.
    const fullRead = () => calls.some((c) => c.path === "/fapi/v2/positionRisk" || c.path === "/fapi/v1/openOrders");
    await waitFor(async () => fullRead(), Boolean);
    expect(fullRead()).toBe(true);
    // Tidy.
    await send("POST", `/api/terminal/trades/${trade.id}/close`, {});
    await send("PUT", "/api/account-settings", { name: "Binance Watched", feeMode: "percent", makerFee: 0, takerFee: 0, track: false }, me);
  });

  it("takes some off at market as a partial, and adds more as an add in the ledger", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79000, targets: [], qty: 0.04, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(position.amt).toBeCloseTo(0.04);

    calls.length = 0;
    const half = await send("POST", `/api/terminal/trades/${trade.id}/reduce`, { fraction: 0.5 });
    expect(half.status).toBe(200);
    const sold = calls.find((x) => x.method === "POST" && x.path === "/fapi/v1/order")!;
    expect(sold.params).toMatchObject({ type: "MARKET", side: "SELL", positionSide: "LONG", quantity: "0.020" });
    expect(position.amt).toBeCloseTo(0.02);
    let t = (await half.json()).trade;
    expect(t.status).toBe("open");
    expect(t.fills).toMatchObject([{ kind: "partial", size: 0.02, price: 80010 }]);

    calls.length = 0;
    const more = await send("POST", `/api/terminal/trades/${trade.id}/add`, { qty: 0.01 });
    expect(more.status).toBe(200);
    const bought = calls.find((x) => x.method === "POST" && x.path === "/fapi/v1/order")!;
    expect(bought.params).toMatchObject({ type: "MARKET", side: "BUY", positionSide: "LONG", quantity: "0.010" });
    expect(position.amt).toBeCloseTo(0.03);
    t = (await more.json()).trade;
    expect(t.fills.map((f: any) => f.kind).sort()).toEqual(["add", "partial"]);
    expect(t.fills.find((f: any) => f.kind === "add")).toMatchObject({ size: 0.01, price: 80010 });

    // A resting add is a limit under the tag; the close takes it off with the rest.
    const resting = await send("POST", `/api/terminal/trades/${trade.id}/add`, { qty: 0.01, price: 79000 });
    expect(resting.status).toBe(200);
    expect(restingFor(`${placed.tag}-a`)).toHaveLength(1);
    const c = await send("POST", `/api/terminal/trades/${trade.id}/close`, {});
    expect(c.status).toBe(200);
    expect(restingFor(`${placed.tag}-a`)).toHaveLength(0);
    expect(position.amt).toBe(0);
    const closed = (await c.json()).trade;
    expect(closed).toMatchObject({ status: "closed", exitReason: "discretion", exitPrice: 80010 });
    // The partial and the add stay in the ledger; the exit is the rest.
    expect(closed.fills).toHaveLength(2);
  });

  it("closes a trade that was flattened from the venue's own app, as a close by hand", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79000, targets: [], qty: 0.01, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const { trade } = await r.json();
    // Somebody sells the position from the app: an order this terminal never placed.
    const outside: StubOrder = {
      orderId: nextId++, clientOrderId: "app-close", symbol: "BTCUSDT", side: "SELL", positionSide: "LONG", type: "MARKET", status: "NEW",
      price: "0", stopPrice: "0", origQty: "0.01", executedQty: "0", avgPrice: "0", closePosition: false, reduceOnly: false, time: Date.now(), updateTime: Date.now(),
    };
    orders.push(outside);
    fillOrder(outside.orderId, 80250);
    expect(position.amt).toBe(0);
    await send("POST", "/api/terminal/reconcile", {});
    const t = await store.getTrade(trade.id);
    expect(t).toMatchObject({ status: "closed", exitPrice: 80250, exitReason: "discretion" });
  });

  it("moves a resting entry to a new price, and the plan's entry and risk with it", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 79000, stop: 78000, targets: [81000], qty: 0.01, leverage: 2 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(restingFor(`${placed.tag}-e`)).toHaveLength(1);
    const m = await send("POST", `/api/terminal/trades/${trade.id}/entry`, { price: 79200 });
    expect(m.status).toBe(200);
    const body = await m.json();
    expect(body.order).toMatchObject({ type: "LIMIT", price: 79200, status: "NEW" });
    expect(body.trade).toMatchObject({ status: "pending", entryPrice: 79200, riskAmount: 12 });
    const still = restingFor(`${placed.tag}-e`);
    expect(still).toHaveLength(1);
    expect(still[0].orderId).toBe(body.order.orderId);
    expect(orders.find((o) => o.orderId === placed.entryOrderId)?.status).toBe("CANCELED");
    const ref = JSON.parse(body.trade.terminal);
    expect(ref.entryOrderId).toBe(body.order.orderId);
    expect(ref.moves).toMatchObject([{ kind: "entry", from: 79000, to: 79200 }]);
    // Not for an open position.
    const open = await send("POST", `/api/terminal/trades/${trade.id}/reduce`, {});
    expect(open.status).toBe(400);
    await send("POST", `/api/terminal/trades/${trade.id}/cancel`, {});
  });

  it("does not place a moved entry again when the old one filled before the cancel", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "limit", entryPrice: 79000, stop: 78000, targets: [81000], qty: 0.01, leverage: 2 },
    });
    const { trade } = await r.json();
    calls.length = 0;
    fillBeforeCancel = true;
    const m = await send("POST", `/api/terminal/trades/${trade.id}/entry`, { price: 79200 });
    expect(m.status).toBe(200);
    const body = await m.json();
    expect(body.order).toBeNull();
    expect(body.trade).toMatchObject({ status: "open", entryPrice: 79000 });
    expect(calls.filter((c) => c.method === "POST" && c.path === "/fapi/v1/order")).toEqual([]);
    expect((await send("POST", `/api/terminal/trades/${trade.id}/close`, {})).status).toBe(200);
  });

  it("pins the idea, logs each move with the mark and R it was made at, sees the original target hit on the tape, and reviews the management once closed", async () => {
    spikes.clear();
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79010, targets: [81010], qty: 0.02, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(placed.idea).toMatchObject({ entry: 80010, stop: 79010, targets: [81010], qty: 0.02 });
    // Watched from the first read-back: nothing reached yet.
    await send("POST", "/api/terminal/reconcile", {});
    let t = await store.getTrade(trade.id);
    let ref = JSON.parse(t.terminal);
    expect(ref.planWatch).toBeTruthy();
    expect(ref.planWatch.first).toBeUndefined();
    expect(t.noManagementOutcome).toBeNull();

    // The stop moved to breakeven: the move carries the mark (80020 on the stub) and the R at it.
    const m = await send("POST", `/api/terminal/trades/${trade.id}/stop`, { price: 80010 });
    expect(m.status).toBe(200);
    ref = JSON.parse((await m.json()).trade.terminal);
    expect(ref.moves).toHaveLength(1);
    expect(ref.moves[0]).toMatchObject({ kind: "stop", from: 79010, to: 80010, mark: 80020 });
    expect(ref.moves[0].r).toBeCloseTo(0.01, 2);

    // Half off: a reduce on the record too.
    await send("POST", `/api/terminal/trades/${trade.id}/reduce`, { fraction: 0.5 });
    t = await store.getTrade(trade.id);
    ref = JSON.parse(t.terminal);
    expect(ref.moves.map((x: any) => x.kind)).toEqual(["stop", "reduce"]);

    // The tape reaches the original target this minute.
    spikes.set(minuteOf(Date.now()), { h: 81020, l: 80000 });
    await send("POST", "/api/terminal/reconcile", {});
    t = await store.getTrade(trade.id);
    ref = JSON.parse(t.terminal);
    expect(ref.planWatch.first).toBe("target");
    expect(ref.planWatch.targetHitPrice).toBe(81010);
    // Written as the plan's answer, by the market, while the trade is still on.
    expect(t.status).toBe("open");
    expect(t).toMatchObject({ noManagementOutcome: "target_first", outcomeSource: "auto" });
    const log = await store.listTerminalLog(50);
    expect(log.some((l: any) => l.tradeId === trade.id && l.action === "plan-hit" && /"kind":"target"/.test(l.request ?? ""))).toBe(true);

    // Closed by hand: the review runs on the next pass, against the plan's answer.
    modelCalls = [];
    const c = await send("POST", `/api/terminal/trades/${trade.id}/close`, {});
    expect(c.status).toBe(200);
    expect((await c.json()).trade.status).toBe("closed");
    await send("POST", "/api/terminal/reconcile", {});
    t = await store.getTrade(trade.id);
    ref = JSON.parse(t.terminal);
    expect(ref.moves.map((x: any) => x.kind)).toEqual(["stop", "reduce", "close"]);
    expect(ref.review).toMatchObject({ verdict: "hurt", basis: { planVerdict: "target_first", planR: 1 } });
    expect(ref.review.lesson).toBe("Let the plan run to its target.");
    // This trade's review alone: trades closed by earlier tests, with no plan verdict, are reviewed once their
    // waiting time is up, and a slow run lets that fall in here.
    const mine = () => modelCalls.filter((c) => c.includes("Stop 79010 → 80010 (breakeven)"));
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toContain("Tape reached the original target 81010");
    // Once: a second pass does not ask again.
    await send("POST", "/api/terminal/reconcile", {});
    expect(mine()).toHaveLength(1);
    // Asked by name, it reads again.
    const again = await send("POST", `/api/terminal/trades/${trade.id}/review`, {});
    expect(again.status).toBe(200);
    expect(mine()).toHaveLength(2);
    spikes.clear();
  });

  it("keeps a testnet trade out of the journal, and lets a position whose record was deleted be adopted back", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79010, targets: [81010], qty: 0.01, leverage: 2 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    // Practice: the journal's list does not have it; the terminal's does; its own page does.
    expect(trade.paper).toBe(true);
    const journal = (await get("/api/trades")) as any[];
    expect(journal.some((t) => t.id === trade.id)).toBe(false);
    const terminalTrades = (await get("/api/terminal/trades")) as any[];
    expect(terminalTrades.some((t) => t.id === trade.id)).toBe(true);
    expect((await get(`/api/trades/${trade.id}`)).id).toBe(trade.id);
    expect((await store.listTrades()).some((t) => t.id === trade.id)).toBe(false);

    // The record deleted by hand: the position and its stop stay on the venue.
    const del = await send("DELETE", `/api/trades/${trade.id}`);
    expect(del.status).toBeLessThan(300);
    expect(position.amt).toBeCloseTo(0.01);
    expect(algos.find((a) => a.algoId === placed.stopOrderId)!.algoStatus).toBe("NEW");

    // Adopted: a new trade from the venue's figures, the resting stop and target as its brackets.
    const a = await send("POST", "/api/terminal/adopt", { account: ACCOUNT, symbol: "BTCUSDT", positionSide: "LONG" });
    expect(a.status).toBe(201);
    const adopted = (await a.json()).trade;
    expect(adopted).toMatchObject({ status: "open", direction: "long", size: 0.01, entryPrice: 80010, initialStop: 79010, initialTarget: 81010, paper: true });
    const ref = JSON.parse(adopted.terminal);
    expect(ref).toMatchObject({ symbol: "BTCUSDT", positionSide: "LONG", stopOrderId: placed.stopOrderId, targetOrderIds: placed.targetOrderIds, entryOrderId: null, unprotected: false });
    expect(ref.idea).toMatchObject({ entry: 80010, stop: 79010, targets: [81010] });
    // Not twice.
    expect((await send("POST", "/api/terminal/adopt", { account: ACCOUNT, symbol: "BTCUSDT", positionSide: "LONG" })).status).toBe(409);

    // Managed like any other: the stop moves, the read-back keeps it, the close flattens it.
    const m = await send("POST", `/api/terminal/trades/${adopted.id}/stop`, { price: 79500 });
    expect(m.status).toBe(200);
    expect(algos.find((a) => a.algoId === placed.stopOrderId)!.algoStatus).toBe("CANCELED");
    await send("POST", "/api/terminal/reconcile", {});
    let t = await store.getTrade(adopted.id);
    expect(t.status).toBe("open");
    const c = await send("POST", `/api/terminal/trades/${adopted.id}/close`, {});
    expect(c.status).toBe(200);
    t = (await c.json()).trade;
    expect(t).toMatchObject({ status: "closed", exitReason: "discretion" });
    expect(position.amt).toBe(0);
  });

  it("rests a partial take at a price, and cancels one order off the book with the trade told", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "long", entryType: "market", entryPrice: 80010, stop: 79010, targets: [], qty: 0.04, leverage: 3 },
    });
    expect(r.status).toBe(201);
    const { trade, placed } = await r.json();
    expect(placed.stopOrderId).toBeTruthy();

    // A take for a quarter at 80500: a take-profit with a quantity, not a close-position one.
    calls.length = 0;
    const take = await send("POST", `/api/terminal/trades/${trade.id}/take`, { qty: 0.01, price: 80500 });
    expect(take.status).toBe(200);
    const sent = calls.find((c) => c.method === "POST" && c.path === "/fapi/v1/algoOrder")!;
    expect(sent.params).toMatchObject({ type: "TAKE_PROFIT_MARKET", quantity: "0.010", triggerPrice: "80500.0", positionSide: "LONG", side: "SELL" });
    expect(sent.params.closePosition).toBeUndefined();
    const { order } = await take.json();
    let ref = JSON.parse((await store.getTrade(trade.id)).terminal);
    expect(ref.targetOrderIds).toContain(order.orderId);
    expect(ref.moves.at(-1)).toMatchObject({ kind: "target", to: 80500, qty: 0.01 });
    // On the wrong side of the mark it is refused before it is sent.
    expect((await send("POST", `/api/terminal/trades/${trade.id}/take`, { qty: 0.01, price: 79900 })).status).toBe(400);

    // It fires: a partial in the ledger, the position still on.
    fillOrder(order.orderId, 80500);
    await send("POST", "/api/terminal/reconcile", {});
    let t = await store.getTrade(trade.id);
    expect(t.status).toBe("open");
    expect(t.fills).toMatchObject([{ kind: "partial", size: 0.01, price: 80500 }]);

    // A resting add, then cancelled from the orders list: the trade no longer names it.
    const added = await send("POST", `/api/terminal/trades/${trade.id}/add`, { qty: 0.01, price: 79500 });
    const addId = (await added.json()).order.orderId;
    ref = JSON.parse((await store.getTrade(trade.id)).terminal);
    expect(ref.addOrderIds).toEqual([addId]);
    const c1 = await send("POST", "/api/terminal/orders/cancel", { account: ACCOUNT, symbol: "BTCUSDT", orderId: addId });
    expect(c1.status).toBe(200);
    expect((await c1.json()).trades).toEqual([trade.id]);
    ref = JSON.parse((await store.getTrade(trade.id)).terminal);
    expect(ref.addOrderIds).toEqual([]);
    expect(orders.find((o) => o.orderId === addId)!.status).toBe("CANCELED");

    // The stop cancelled the same way: the trade is unprotected and says so.
    const c2 = await send("POST", "/api/terminal/orders/cancel", { account: ACCOUNT, symbol: "BTCUSDT", orderId: placed.stopOrderId });
    expect(c2.status).toBe(200);
    ref = JSON.parse((await store.getTrade(trade.id)).terminal);
    expect(ref.stopOrderId).toBeNull();
    expect(ref.unprotected).toBe(true);
    const log = await store.listTerminalLog(20);
    expect(log.filter((l: any) => l.action === "cancel-order" && l.ok)).toHaveLength(2);

    await send("POST", `/api/terminal/trades/${trade.id}/close`, {});
    t = await store.getTrade(trade.id);
    expect(t.status).toBe("closed");
    expect(position.amt).toBe(0);
  });

  it("reads the ticker strip off the account's own host", async () => {
    const t = await get(`/api/terminal/ticker?account=${encodeURIComponent(ACCOUNT)}&symbol=btcusdt`);
    expect(t).toMatchObject({ symbol: "BTCUSDT", last: 80010, changePct: -0.51, high: 80900, low: 79500, mark: 80020, fundingRate: 0.0001, nextFundingTime: 1793120000000 });
  });

  it("cancels a resting plan: every order off, the trade marked pulled", async () => {
    const r = await send("POST", "/api/terminal/send", {
      account: ACCOUNT,
      plan: { symbol: "BTCUSDT", side: "short", entryType: "limit", entryPrice: 81000, stop: 81500, targets: [79000, 78000], qty: 0.02, leverage: 2 },
    });
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(body.placed.armOnFill.targets).toHaveLength(2);
    expect(restingFor(body.placed.tag)).toHaveLength(1);
    const c = await send("POST", `/api/terminal/trades/${body.trade.id}/cancel`, {});
    expect((await c.json()).trade).toMatchObject({ status: "cancelled", cancelReason: "pulled" });
    expect(restingFor(body.placed.tag)).toHaveLength(0);
  });

  it("keeps the venue sync off the terminal's trades, and the terminal's trades out of the claim", async () => {
    // The stub's fills carry a position side, which the read-only sync sets
    // aside as hedge-mode; the terminal's own reconcile is the writer here.
    const r = await send("POST", "/api/binance/sync", { account: ACCOUNT });
    const s = await r.json();
    expect(s.accounts[0].created).toBe(0);
    const all = await store.listTrades();
    expect(all.filter((t: any) => t.account === ACCOUNT && !t.terminal)).toHaveLength(0);
  });
});
