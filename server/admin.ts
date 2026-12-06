/**
 * The owner's own tools: the terminal, the screener and the portfolio
 * exist only for the account that owns the journal (accounts.is_owner,
 * claimed once by OWNER_EMAIL). To anyone else the routes answer 404, as
 * if they were not there, and the tabs are not drawn.
 */
import type { NextFunction, Request, Response } from "express";

export const isAdmin = (req: Request): boolean => req.account?.isOwner === true;

/** A guard for a route prefix: the owner passes, everyone else gets a 404. */
export function adminOnly(req: Request, res: Response, next: NextFunction): void {
  if (!isAdmin(req)) {
    res.status(404).json({ message: "Not found" });
    return;
  }
  next();
}

/**
 * The chat: the owner, and whoever CHAT_EMAILS names (comma separated). Its tools read the market and the asker's
 * own journal only, never the owner's portfolio, Sigil or Call Sheet, so lending it is safe.
 */
const chatEmails = (): string[] =>
  (process.env.CHAT_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
export const chatAllowedFor = (user: { isOwner?: boolean | null; email?: string | null } | null | undefined): boolean =>
  user?.isOwner === true || (!!user?.email && chatEmails().includes(user.email.trim().toLowerCase()));
export function chatOnly(req: Request, res: Response, next: NextFunction): void {
  if (!chatAllowedFor(req.account as { isOwner?: boolean; email?: string } | undefined)) {
    res.status(404).json({ message: "Not found" });
    return;
  }
  next();
}
