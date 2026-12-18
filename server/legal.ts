/**
 * The terms and the privacy page: two plain files that ship with the client
 * (client/public), served at /terms and /privacy to anyone, signed in or not.
 * Registered ahead of the session and the sign-in wall, as the tour is ahead
 * of the wall (server/demo.ts): a page that says what is kept about a person
 * should not start by reading a cookie.
 */
import type { Express } from "express";
import fs from "node:fs";
import path from "node:path";

export const LEGAL_PAGES = ["terms", "privacy"] as const;

/** Where the built client keeps a page, and where the source does when the server runs from it. */
export const legalFiles = (name: string): string[] => [
  ...(typeof __dirname === "string" ? [path.resolve(__dirname, "public", `${name}.html`)] : []),
  path.resolve(process.cwd(), "dist", "public", `${name}.html`),
  path.resolve(process.cwd(), "client", "public", `${name}.html`),
];

export function registerLegalPages(app: Express): void {
  for (const name of LEGAL_PAGES) {
    app.get(`/${name}`, (_req, res) => {
      const file = legalFiles(name).find((f) => fs.existsSync(f));
      if (!file) return res.status(404).send("Not found");
      res.setHeader("Cache-Control", "no-cache");
      // The path is this server's own, so a dot in a folder above the checkout is no reason to refuse it.
      res.sendFile(file, { dotfiles: "allow" });
    });
  }
}
