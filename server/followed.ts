/**
 * The followed portfolios' positions opened and closed, for the header's
 * bell: one short list for both, so a page that is not the portfolio does
 * not have to load either portfolio whole to know something happened.
 *
 * Owner-only, like the portfolios themselves.
 */
import type { Express, Request, Response } from "express";
import { adminOnly } from "./admin";
import { astekzStore, sigilStore } from "./storage";
import { astekzChanges, type AstekzSnapshot } from "@shared/astekz";
import type { SigilChange } from "@shared/sigil";
import { astekzUpdates, moveEvents, sigilUpdates, type MoveEvent } from "@shared/position-moves";

/** How far back the list goes, and how long it may be. */
const WINDOW_DAYS = 45;
const MAX_EVENTS = 80;

const parse = <T,>(raw: string): T | null => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

export async function followedEvents(now = Date.now()): Promise<MoveEvent[]> {
  const since = new Date(now - WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  const sigil = (await sigilStore.changes()).map((b) => parse<SigilChange>(b)).filter((c): c is SigilChange => !!c && c.date >= since);
  const days = (await astekzStore.all(WINDOW_DAYS + 1))
    .map((r) => {
      const snap = parse<AstekzSnapshot>(r.body);
      return snap ? { day: r.day, snap } : null;
    })
    .filter((d): d is { day: string; snap: AstekzSnapshot } => !!d);
  const astekz = astekzChanges(days).filter((c) => c.date >= since);
  return [...moveEvents("sigil", sigilUpdates(sigil)), ...moveEvents("astekz", astekzUpdates(astekz))]
    .sort((a, b) => b.date.localeCompare(a.date) || a.portfolio.localeCompare(b.portfolio))
    .slice(0, MAX_EVENTS);
}

export function registerFollowedRoutes(app: Express): void {
  app.use("/api/followed", adminOnly);
  app.get("/api/followed/moves", async (_req: Request, res: Response) => {
    res.json({ events: await followedEvents() });
  });
}
