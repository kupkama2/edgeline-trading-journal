import { QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient, setTransport } from "../client/src/lib/queryClient";
import { candlesQuery, fetchTerminalPage, putOnScreen } from "../client/src/lib/terminal";

/** Every read the page sent: what it said it was for, whether it was let go, and its answer. */
let sent: { url: string; why: string; signal?: AbortSignal | null; answer: (c: number) => void }[] = [];
const settle = () => new Promise((r) => setTimeout(r, 10));
const bars = (c: number) => ({ candles: [{ t: 1, o: 1, h: 1, l: 1, c }] });
const query = (tf = "15m") => candlesQuery("SOL", tf, "hyperliquid");
const held = () => queryClient.getQueryData<any>(query().queryKey)?.candles[0].c;
let leave = () => {};

beforeEach(() => {
  sent = [];
  setTransport(
    (url, init) =>
      new Promise((ok, no) => {
        init?.signal?.addEventListener("abort", () => no(new DOMException("gone", "AbortError")));
        sent.push({ url, why: (init?.headers as any)["X-Read-For"], signal: init?.signal, answer: (c) => ok(Response.json(bars(c))) });
      }),
  );
});
afterEach(() => {
  leave();
  leave = () => {};
  queryClient.clear();
});

it("says what each read is for", async () => {
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  for (const q of [query(), query("4h"), candlesQuery("ETH", "15m", "hyperliquid")]) void queryClient.prefetchQuery(q);
  void fetchTerminalPage("SOL", "15m", 5, "hyperliquid");
  await settle();
  expect(sent.map((s) => s.why)).toEqual(["chart", "beside", "ahead", "beside"]);
});

it("asks again for the chart when a market being read ahead is opened, and shows that answer", async () => {
  void queryClient.prefetchQuery(query());
  await settle();
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  const stop = new QueryObserver(queryClient, query()).subscribe(() => {});
  await settle();
  expect(sent.map((s) => s.why)).toEqual(["ahead", "chart"]);
  expect(sent[0].signal?.aborted).toBe(true);
  sent[1].answer(2);
  await settle();
  expect(held()).toBe(2);
  stop();
});

it("does not lose the refresh of a market opened while its bars were being read again", async () => {
  queryClient.setQueryData(query().queryKey, bars(1));
  void queryClient.prefetchQuery({ ...query(), staleTime: 0 });
  await settle();
  expect(sent).toHaveLength(1);
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  const stop = new QueryObserver(queryClient, query()).subscribe(() => {});
  await settle();
  expect(sent.map((s) => s.why)).toEqual(["ahead", "chart"]);
  sent[1].answer(2);
  await settle();
  expect(held()).toBe(2);
  stop();
});

it("reads a timeframe again when it goes from beside the chart to being the chart", async () => {
  const leave4h = putOnScreen("SOL", "4h", "hyperliquid");
  void queryClient.prefetchQuery(query());
  await settle();
  sent[0].answer(1);
  await settle();
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  leave4h();
  // What is held stays up meanwhile.
  expect(held()).toBe(1);
  await settle();
  expect(sent.map((s) => s.why)).toEqual(["beside", "chart"]);
  sent[1].answer(2);
  await settle();
  expect(held()).toBe(2);
  // Read as the chart: gone back to, it is not asked for again.
  leave();
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  await settle();
  expect(sent).toHaveLength(2);
});

it("reads it again on coming back when the chart was left before that answer was in", async () => {
  const keep = putOnScreen("SOL", "4h", "hyperliquid");
  void queryClient.prefetchQuery(query());
  await settle();
  sent[0].answer(1);
  await settle();
  const away = putOnScreen("SOL", "15m", "hyperliquid");
  const stop = new QueryObserver(queryClient, query()).subscribe(() => {});
  await settle();
  stop();
  away();
  await settle();
  expect(sent[1].signal?.aborted).toBe(true);
  leave = putOnScreen("SOL", "15m", "hyperliquid");
  await settle();
  expect(sent.map((s) => s.why)).toEqual(["beside", "chart", "chart"]);
  sent[2].answer(3);
  await settle();
  expect(held()).toBe(3);
  keep();
});
