import { describe, expect, it } from "vitest";
import { crossSiteWrite, securityHeaders } from "../server/origin";

/** A write under /api is taken from this site's own pages, from a caller with no page at all, or with a token. */
describe("writes from another site", () => {
  const hosts = ["journal.example"];
  const ask = (over: Partial<Parameters<typeof crossSiteWrite>[0]>) => crossSiteWrite({ method: "POST", path: "/api/trades", hosts, ...over });

  it("lets this site's own pages write", () => {
    expect(ask({ origin: "https://journal.example" })).toBe(false);
    expect(ask({ origin: "https://JOURNAL.example" })).toBe(false);
    expect(ask({ origin: "http://localhost:5000", hosts: ["localhost:5000"] })).toBe(false);
    // Reached by another name than the one the server sees: PUBLIC_URL's host counts.
    expect(ask({ origin: "https://journal.example", hosts: ["internal:10000", undefined, "https://journal.example"] })).toBe(false);
  });

  it("refuses a write a page elsewhere sent", () => {
    expect(ask({ origin: "https://elsewhere.example" })).toBe(true);
    expect(ask({ origin: "https://journal.example.elsewhere.example" })).toBe(true);
    expect(ask({ origin: "https://journal.example:8443" })).toBe(true);
    expect(ask({ origin: "null" })).toBe(true);
    expect(ask({ origin: "https://elsewhere.example", method: "delete", path: "/api/trades/4" })).toBe(true);
    expect(ask({ origin: "https://elsewhere.example", path: "/api/logout" })).toBe(true);
    expect(ask({ origin: "https://elsewhere.example", hosts: [] })).toBe(true);
  });

  it("leaves reads alone, and whatever is not the API", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) expect(ask({ origin: "https://elsewhere.example", method })).toBe(false);
    expect(ask({ origin: "https://elsewhere.example", path: "/tour" })).toBe(false);
    expect(ask({ origin: "https://elsewhere.example", path: "/apiary" })).toBe(false);
  });

  it("lets the callers with no page through: a cron job, a push script, the bot", () => {
    for (const path of ["/api/call-sheet/push", "/api/call-sheet/intake", "/api/sigil/push", "/api/screener/cron"]) {
      expect(ask({ path })).toBe(false);
      expect(ask({ path, origin: "" })).toBe(false);
      expect(ask({ path, authorization: "Bearer a-token-of-some-length" })).toBe(false);
    }
  });

  it("lets a token through from another site's page, and nothing that only looks like one", () => {
    expect(ask({ origin: "https://chat.example", path: "/api/call-sheet/intake", authorization: "Bearer a-token-of-some-length" })).toBe(false);
    expect(ask({ origin: "https://chat.example", authorization: "bearer a-token-of-some-length" })).toBe(false);
    expect(ask({ origin: "https://chat.example", authorization: "Bearer " })).toBe(true);
    expect(ask({ origin: "https://chat.example", authorization: "Basic abc" })).toBe(true);
  });
});

describe("the headers on every answer", () => {
  it("insists on HTTPS only in production, and never forbids this site framing itself", () => {
    const prod = securityHeaders(true);
    const dev = securityHeaders(false);
    expect(prod["Strict-Transport-Security"]).toMatch(/^max-age=\d{8}/);
    expect(dev["Strict-Transport-Security"]).toBeUndefined();
    for (const h of [prod, dev]) {
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
      expect(h["X-Frame-Options"]).toBe("SAMEORIGIN");
      expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["Permissions-Policy"]).toBe("camera=(), microphone=(), geolocation=()");
      expect(h["Content-Security-Policy"]).toBeUndefined();
    }
  });
});
