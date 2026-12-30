/**
 * How much of a request's body is read.
 *
 * Large only on the routes whose point is something large: a screenshot, an
 * export, an import, a conversation. Everything else is a form's worth of
 * JSON and is held to that. Mounted behind the sign-in wall (server/index.ts),
 * so whoever is refused there is refused before a byte of their body is read.
 *
 * It used to be read for anyone, on any path, at 25 MB a time and kept twice;
 * a handful of such requests at once is more memory than the host has.
 */
import express, { type NextFunction, type Request, type Response } from "express";

export const LARGE_BODY = /^\/api\/(trades\/\d+\/images|trades\/\d+\/read-note|trades\/import(-csv|-positions)?|trades|parse-screenshot|read-close|notes\/read|analyze-rationale|debrief|chat(\/.*)?|sigil\/(upload|seed)|call-sheet\/(import|push|intake(\/heartbeat)?|archive|hand\/read))\/?$/;

const largeJson = express.json({ limit: "25mb" });
const smallJson = express.json({ limit: "512kb" });

export function bodyParser(req: Request, res: Response, next: NextFunction): void {
  (LARGE_BODY.test(req.path) ? largeJson : smallJson)(req, res, next);
}
