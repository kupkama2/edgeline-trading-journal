/**
 * The built scripts and styles, sent already compressed.
 *
 * The build leaves a brotli copy beside each file under assets/
 * (script/build.ts). A browser that takes brotli is handed the copy as it
 * lies on disk: smaller than gzip by a fifth or so, and the server spends
 * nothing compressing, where it used to gzip the same megabyte of script
 * afresh for every visitor on a tenth of a processor.
 *
 * Only the hashed files under /assets, and only the ones the build made a
 * copy of: the list is read once at start, and a request is matched against
 * it by name, so nothing a visitor types reaches the disk. Anything else
 * (no brotli in Accept-Encoding, no copy, another path) falls through to
 * the static files and the gzip layer exactly as before.
 */
import fs from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** The file kinds worth a brotli copy: text, in other words. Images and fonts are compressed already. */
export const compressible = (file: string) => path.extname(file).toLowerCase() in TYPES;

/** Whether an Accept-Encoding header takes brotli: named, and not with a quality of zero. */
export function acceptsBrotli(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header.join(",") : (header ?? "");
  return value.split(",").some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (name.trim() !== "br") return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    return q == null || Number(q.slice(2)) > 0;
  });
}

/** The middleware for one build directory. Mounted ahead of the static files. */
export function precompressed(distPath: string) {
  const assets = path.join(distPath, "assets");
  // URL path → the copy on disk, for every asset that has one.
  const copies = new Map<string, { file: string; type: string }>();
  try {
    for (const name of fs.readdirSync(assets)) {
      if (!name.endsWith(".br")) continue;
      const original = name.slice(0, -3);
      const type = TYPES[path.extname(original).toLowerCase()];
      if (type && fs.existsSync(path.join(assets, original))) copies.set(`/assets/${original}`, { file: path.join(assets, name), type });
    }
  } catch {
    /* no assets directory: nothing to hand out */
  }
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const copy = copies.get(req.path);
    if (!copy) return next();
    // Said either way: a cache must not hand the brotli copy to a browser that did not ask for it.
    res.vary("Accept-Encoding");
    if (!acceptsBrotli(req.headers["accept-encoding"])) return next();
    res.setHeader("Content-Type", copy.type);
    res.setHeader("Content-Encoding", "br");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(copy.file, (err) => {
      // The copy went missing after start: the plain file is still there.
      if (err && !res.headersSent) {
        res.removeHeader("Content-Encoding");
        res.removeHeader("Content-Type");
        next();
      }
    });
  };
}
