import type { NextFunction, Request, Response } from "express";

const CANDLES = "/api/terminal/candles";
const READ_FOR = ["chart", "beside", "ahead"];

/**
 * One line per API request: method, path, status, time. The response body
 * used to be appended in full — every trade, note and member email on each
 * refetch, and image payloads megabytes at a time — which cost a second
 * serialisation per request and kept the journal's contents in the host's
 * logs, where nobody had agreed to keep them.
 *
 * A chart's bars also say what they were read for (the page's X-Read-For): a
 * minute is long for the chart on screen and as meant for a market nobody has
 * opened. And they say when the page left before its answer, or a chart given
 * up on would not show.
 */
export const requestLog = (log: (line: string) => void) => (req: Request, res: Response, next: NextFunction): void => {
  const start = Date.now();
  const path = req.path;
  const candles = path === CANDLES;
  // Only the words known here: a header is anyone's to write.
  const why = candles ? READ_FOR.find((r) => r === req.get("x-read-for")) : undefined;
  const line = (end: string) => log(`${req.method} ${path} ${end} ${Date.now() - start}ms${why ? ` (${why})` : ""}`);
  if (path.startsWith("/api")) res.on("finish", () => line(`${res.statusCode} in`));
  if (candles) res.on("close", () => !res.writableFinished && line("left after"));
  next();
};
