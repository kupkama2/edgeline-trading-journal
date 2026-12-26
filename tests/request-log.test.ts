import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestLog } from "../server/request-log";

let server: Server;
let base = "";
let lines: string[] = [];

beforeEach(async () => {
  lines = [];
  const app = express();
  app.use(requestLog((l) => lines.push(l.replace(/\d+ms/, "Nms"))));
  // One that never answers, the way a read waiting in the queue does not.
  app.get("/api/terminal/candles", (req, res) => void (req.query.wait ? undefined : res.json({})));
  app.get("/api/trades", (req, res) => void (req.query.wait ? undefined : res.json([])));
  app.get("/page", (_req, res) => void res.send("ok"));
  await new Promise<void>((up) => (server = app.listen(0, "127.0.0.1", up)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => new Promise((down) => (server.closeAllConnections(), server.close(down))));

const get = (path: string, why?: string, signal?: AbortSignal) => fetch(base + path, { headers: why ? { "x-read-for": why } : {}, signal });
const leave = (path: string, why?: string) => get(path, why, AbortSignal.timeout(80)).catch(() => undefined);

it("says what a chart's bars were read for, and nothing a page made up", async () => {
  for (const why of ["chart", "beside", "ahead", undefined, "x) 200 (y"]) await get("/api/terminal/candles?symbol=BTC", why);
  const plain = "GET /api/terminal/candles 200 in Nms";
  await vi.waitFor(() => expect(lines).toEqual([`${plain} (chart)`, `${plain} (beside)`, `${plain} (ahead)`, plain, plain]));
});

it("says when the page left before its bars came, once", async () => {
  await leave("/api/terminal/candles?wait=1", "chart");
  await vi.waitFor(() => expect(lines).toEqual(["GET /api/terminal/candles left after Nms (chart)"]));
});

it("leaves the other requests as they were", async () => {
  await get("/api/trades", "chart");
  await get("/page");
  await leave("/api/trades?wait=1");
  await get("/api/trades");
  await vi.waitFor(() => expect(lines).toEqual(["GET /api/trades 200 in Nms", "GET /api/trades 200 in Nms"]));
});
