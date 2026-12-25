/**
 * The shared chart at /chart: the terminal's chart by itself, for anyone with the link. A file and nothing more: no
 * session is read, and the page asks this server for no data (client/src/lib/public-market.ts). Registered ahead of
 * the session, as the legal pages are. In development vite serves it (server/vite.ts).
 */
import type { Express } from "express";
import fs from "node:fs";
import path from "node:path";

export const CHART_PATH = "/chart";
export function registerChartPage(app: Express, dir = typeof __dirname === "string" ? path.resolve(__dirname, "public") : path.resolve(process.cwd(), "dist", "public")): void {
  app.get(CHART_PATH, (_req, res) => {
    const file = path.join(dir, "chart.html");
    if (!fs.existsSync(file)) return res.status(404).send("Not found");
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(file, { dotfiles: "allow" });
  });
}
