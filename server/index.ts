import "dotenv/config";
import compression from "compression";
import express, { Response, NextFunction } from 'express';
import type { Request } from 'express';
import { bearerMatches } from './bearer';
import { registerRoutes } from "./routes";
import { loggableError } from "./errors";
import { setupAuth } from "./auth";
import { surviveTypesFetchCut } from "./db-cut";
import { serveStatic } from "./static";
import { createServer } from "node:http";
import { bodyParser } from "./body";
import { sameOriginWrites, securityHeaders } from "./origin";

// Before anything asks the database: a connection cut in its first moment does not end the server (server/db-cut.ts).
surviveTypesFetchCut();

const app = express();

/*
 * Everything leaves compressed. The main script is 1.2 MB of text and gzips
 * to a quarter of that; a journal's trades, the same. Without this, every
 * visit on a slow line paid for all of it in full, and the free host's
 * narrow pipe made it worse. Threshold low enough that API answers count.
 */
app.use(compression({ threshold: 1024 }));
const httpServer = createServer(app);

/*
 * What every answer says about how a browser may treat it. Written out, not
 * pulled from a package: it is five headers. HTTPS only from here on (in
 * production, where there is HTTPS to insist on); a file is the type it says
 * it is; no other site may put these pages in a frame (the same origin may:
 * the tour frames the demo); another site is told where a link came from, not
 * which page; and nothing here asks for a camera, a microphone or a place.
 * There is no Content-Security-Policy: the pages load fonts, pictures and
 * sockets from several hosts, and a policy that has not been tried against
 * all of them would break the ones it missed.
 */
app.use((_req, res, next) => {
  for (const [name, value] of Object.entries(securityHeaders(process.env.NODE_ENV === "production"))) res.setHeader(name, value);
  next();
});
// A write under /api that a page on another site sent is refused before anything reads it (server/origin.ts).
app.use(sameOriginWrites);

// A request's body is read behind the sign-in wall, and large only where large is the point: see server/body.ts.

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

/*
 * One line per API request: method, path, status, time. The response body
 * used to be appended in full — every trade, note and member email on each
 * refetch, and image payloads megabytes at a time — which cost a second
 * serialisation per request and kept the journal's contents in the host's
 * logs, where nobody had agreed to keep them.
 */
app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  res.on("finish", () => {
    if (path.startsWith("/api")) log(`${req.method} ${path} ${res.statusCode} in ${Date.now() - start}ms`);
  });
  next();
});


(async () => {
  // The one-time move to another database: nothing else starts while it runs (server/db-copy.ts).
  if (process.env.DB_COPY === "1") return (await import("./db-copy")).runCopyOnBoot();

  // Tables must exist before any route can serve a query.
  const { initSchema } = await import("./storage");
  await initSchema();

  /*
   * The hook a pinger calls to keep a sleeping service awake, ahead of the
   * /api guard on purpose: the token, no login. It starts no screener run;
   * only the owner's Update does. Without a token set it does not exist.
   */
  const cronToken = process.env.SCREENER_CRON_TOKEN;
  if (cronToken) {
    app.post("/api/screener/cron", async (req: Request, res: Response) => {
      if (!bearerMatches(req, cronToken)) return res.status(401).json({ message: "No" });
      const { screenerStatus } = await import("./screener");
      res.json({ started: false, status: screenerStatus() });
    });
  }

  // The terms and the privacy page: public, and ahead of the session (server/legal.ts).
  (await import("./legal")).registerLegalPages(app);
  // The shared chart: public too, and no session (server/chart-page.ts).
  if (process.env.NODE_ENV === "production") (await import("./chart-page")).registerChartPage(app);

  // Must precede registerRoutes — the /api guard only protects routes
  // registered after it.
  setupAuth(app);
  // Behind the wall: whoever is refused there is refused before a byte of their body is read.
  // JSON only. No page here posts a form, and a form is the one body another site can send with the visitor's cookie.
  app.use(bodyParser);

  await registerRoutes(httpServer, app);

  // The terminal reads its live trades back on its own; see server/terminal.ts.
  const { startTerminalWatch } = await import("./terminal");
  /*
   * The clocks start apart, not together. A sleeping service is woken by a
   * request, and all three used to do their first round of work in the same
   * few seconds as that request's page load: the watch at once, the charts
   * at five seconds, the screener's clock at fifteen. The watch now
   * waits a few seconds, the charts wait to be asked (see chart-warm.ts),
   * and the screener's clock waits two minutes.
   */
  // One socket to Hyperliquid for every reader of its prices (server/hl-socket.ts). `HL_SOCKET=0` leaves every reader on HTTP.
  if (process.env.HL_SOCKET !== "0") (await import("./hl-socket")).startHlSocket();
  startTerminalWatch(20_000, Number(process.env.TERMINAL_FIRST_PASS_MS ?? "6000"));
  // Price alerts against Hyperliquid's mids, told on Telegram (server/telegram.ts). Idle while none wait.
  (await import("./telegram")).startAlertWatch();
  // The pilot on a Propr account: does nothing until it is switched on.
  (await import("./propr-live")).startProprLive();
  // Terminal rules beside them (server/terminal-rules.ts): conditional cancels, Fibs that follow, Fib alerts, pegged orders;
  // the setup watchlist (server/setup-watch.ts) on the same clock.
  (await import("./terminal-rules")).startRuleWatch();
  // The charts of what is on, and of what just closed, read for whoever is at the page.
  const { startChartWarm } = await import("./chart-warm");
  startChartWarm();
  // The minute's clock: the open-interest snapshot, the coaches' posts, the pilot and the rest. It starts no screener run.
  const { startScreenerClock } = await import("./screener");
  startScreenerClock();
  // A line every ten minutes: what was fetched from outside, by kind, and the memory held (server/meter.ts).
  (await import("./meter")).startMeterLog();
  // Trial journals nobody signed up to keep, deleted when their days are up (server/trial.ts).
  (await import("./trial")).startTrialSweep();

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    /*
     * A 4xx thrown on purpose (a body too large, a malformed one) means its
     * message for the person who sent it. A 5xx is this server's failure,
     * and its message is whatever broke — for a database error, the query
     * and its parameters — so the browser gets a sentence and the log gets
     * the detail, with the parameters cut.
     */
    const message = status < 500 ? err.message || "Bad request" : "Something went wrong on the server — try again.";
    console.error(`${req.method} ${req.path} failed:`, loggableError(err));

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  /*
   * Deliberately NOT reusePort. SO_REUSEPORT lets a second copy of the server
   * bind the same port, and the kernel then load-balances between them — so a
   * stale process serves half of all requests and an updated build appears
   * randomly broken. This app runs as exactly one process everywhere it is
   * deployed; if the port is taken, the right outcome is a loud EADDRINUSE,
   * not silently split traffic.
   */
  httpServer.listen({ port, host: "0.0.0.0" }, () => {
    log(`serving on port ${port}`);
    // The Call Sheet's two big answers, ready before the first page after a deploy asks for them.
    void import("./call-sheet-api").then((m) => m.warmCallSheet()).catch((err) => console.error(`[call-sheet] warm: ${String(err?.message ?? err).slice(0, 200)}`));
  });
  // The bars held before the last restart, back in memory for the first charts asked for.
  void (await import("./bar-persist")).startBarPersistence();
  (await import("./telegram-bot")).startTelegramBot();
})();
