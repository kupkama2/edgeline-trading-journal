import type { Request, Response } from "express";
import { boardOf, liveView, type AccountView, type Board } from "@shared/accounts";
import { proprLiveOn, proprReadAt, readLive } from "./propr-live";

/** Every account's coach trades on one board. Reads the records alone: no exchange is asked and nothing is written. */
export async function accountsRoute(_req: Request, res: Response) {
  res.set("Cache-Control", "private, no-cache");
  const [live, enabled] = await Promise.all([readLive(), proprLiveOn()]);
  const now = Date.now();
  const views: AccountView[] = [];
  if (live) views.push(liveView("propr", live, enabled, proprReadAt() || null, now));
  res.json(boardOf(views) satisfies Board);
}
