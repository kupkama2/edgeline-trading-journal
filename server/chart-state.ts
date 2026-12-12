/**
 * The account's charts across devices: drawings, indicators, line styles, timeframes and favourites, each kept as
 * the browser keeps it (one key, one JSON body). A device reads everything once, then what changed since; each
 * change is written as it happens, the last one to arrive wins. An empty body is a removal.
 */
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { chartStateStore } from "./storage";

/** Only the chart's own settings: drawings per market and the terminal's setup. */
export const CHART_KEY = /^(drawings\.v1\.[A-Za-z0-9._:-]{1,40}|terminal\.[a-z0-9.-]{1,80})$/;
const MAX_BODY = 512 * 1024;
const MAX_KEYS = 2000;

export function registerChartStateRoutes(app: Express): void {
  const uid = (req: Request): number => {
    const id = (req as { userId?: number }).userId;
    if (!id) throw new Error("no account on request");
    return id;
  };

  app.get("/api/chart-state", async (req: Request, res: Response) => {
    const since = typeof req.query.since === "string" && !Number.isNaN(Date.parse(req.query.since)) ? req.query.since : undefined;
    const now = new Date().toISOString();
    res.json({ now, items: await chartStateStore.list(uid(req), since) });
  });

  app.put("/api/chart-state", async (req: Request, res: Response) => {
    const parsed = z.object({ key: z.string().regex(CHART_KEY), body: z.string().max(MAX_BODY) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Which setting, and at most 512 KB." });
    const userId = uid(req);
    if ((await chartStateStore.count(userId)) >= MAX_KEYS && !(await chartStateStore.list(userId)).some((r) => r.key === parsed.data.key)) return res.status(400).json({ message: "Too many chart settings kept." });
    const updatedAt = new Date().toISOString();
    await chartStateStore.put(userId, parsed.data.key, parsed.data.body, updatedAt);
    res.json({ key: parsed.data.key, updatedAt });
  });
}
