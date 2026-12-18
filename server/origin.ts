/**
 * The headers every answer carries, and the rule that a write comes from
 * this site's own pages.
 *
 * The session cookie is sameSite=lax, which already keeps it off another
 * site's POST in a current browser. This is the second lock on the same
 * door: a browser names the page a write came from in its Origin header,
 * and a write under /api whose Origin is some other host is refused, cookie
 * or no cookie.
 *
 * Two kinds of caller are let through by design. One sends no Origin at all:
 * a cron job, the push scripts, the Discord bot, curl. They are not browsers
 * being steered by a stranger's page, and each door they use asks for a token
 * of its own. The other sends `Authorization: Bearer …`: the userscript that
 * posts from another site's page with the intake token. A page cannot make a
 * visitor's browser attach that header to a cross-site request without the
 * server agreeing first, and the token is the credential, not the cookie.
 */
import type { NextFunction, Request, Response } from "express";

export function securityHeaders(production: boolean): Record<string, string> {
  return {
    // A year, as the preload lists ask; only where the site is served over HTTPS at all.
    ...(production ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
    "X-Content-Type-Options": "nosniff",
    // Not DENY: the tour (/tour) shows the demo in a frame on this same origin.
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

const host = (value: string): string | null => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`).host.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Whether a request is a write from another site's page, and so refused.
 * `hosts` are the names this server answers to: the request's Host, and
 * PUBLIC_URL's when the browser reaches it by another name.
 */
export function crossSiteWrite(r: { method: string; path: string; origin?: string | null; authorization?: string | null; hosts: (string | null | undefined)[] }): boolean {
  const method = r.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (r.path !== "/api" && !r.path.startsWith("/api/")) return false;
  if (!r.origin) return false;
  if (/^Bearer\s+\S/i.test(r.authorization ?? "")) return false;
  // "null" (a sandboxed frame, a file) and anything unreadable is no host of ours.
  const from = host(r.origin);
  if (!from) return true;
  return !r.hosts.some((h) => !!h && host(h) === from);
}

export function sameOriginWrites(req: Request, res: Response, next: NextFunction): void {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const refused = crossSiteWrite({
    method: req.method,
    path: req.path,
    origin: one(req.headers.origin),
    authorization: one(req.headers.authorization),
    // The proxy in front (Render's) passes the name the browser used as Host, or failing that as X-Forwarded-Host.
    hosts: [one(req.headers.host), one(req.headers["x-forwarded-host"])?.split(",")[0]?.trim(), process.env.PUBLIC_URL],
  });
  if (refused) {
    res.status(403).json({ message: "That request came from another site." });
    return;
  }
  next();
}
