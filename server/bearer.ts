import type { NextFunction, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";

/**
 * Whether the request carries this token as `Authorization: Bearer …`, compared in constant time. The header
 * only: a token in the query string ends up in access logs.
 */
export function bearerMatches(req: Request, token: string): boolean {
  const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * A door opened only by the token in `envName`: 404 while the token is unset or shorter than 24 characters, 401
 * for a wrong one. Put it before any body parser, so a stranger's body is never read.
 */
export const bearerOnly =
  (envName: string) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const token = process.env[envName] ?? "";
    if (token.length < 24) return void res.status(404).json({ message: "Not found" });
    if (!bearerMatches(req, token)) return void res.status(401).json({ message: "Wrong token." });
    next();
  };
