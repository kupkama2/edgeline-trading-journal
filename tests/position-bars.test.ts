import { afterEach, expect, it } from "vitest";
import { positionReads, warmPosition } from "../client/src/lib/position-bars";
import { candlesQuery } from "../client/src/lib/terminal";
import { queryClient, setTransport } from "../client/src/lib/queryClient";

const now = Date.now();
const row = { price:100, market:"btc", href:"/calls/propr" };
const pair = { price:100, market:"BTCUSDT", href:"/terminal/BTCUSDT/account/LONG" };
afterEach(() => queryClient.clear());

it("matches venue, pair spelling and age on first open, deduplicating only identical reads", () => {
  const reads = positionReads([pair, row, row, {...row, opened:now-7*86400000}, {...row, market:"ES"}], ["BTC"], false, now);
  expect(reads.map(r => [r.symbol,r.feed,r.tf])).toEqual([
    ["BTCUSDT","binance","15m"],["BTC","hyperliquid","15m"],["BTC","hyperliquid","4h"],["ES","sheet","15m"],
  ]);
  expect(positionReads([pair,row],undefined,true)).toHaveLength(1);
});

it("uses the chart cache, skips hidden work and falls back only for inferred pairs", async () => {
  const sent: string[] = [];
  setTransport(async url => {
    sent.push(url);
    return Response.json({candles: url.includes("sheet") ? [{c:1}] : []});
  });
  const [direct] = positionReads([pair], [], false);
  await warmPosition(direct, () => false);
  expect(sent).toHaveLength(0);
  await warmPosition(direct, () => true);
  expect(sent).toEqual(candlesQuery("BTCUSDT","15m","binance").queryKey);
  const [fallback] = positionReads([row], [], false);
  await warmPosition(fallback, () => true);
  await warmPosition(fallback, () => true);
  const key = candlesQuery("BTC","15m","sheet").queryKey;
  expect(sent).toHaveLength(2);
  expect(queryClient.getQueryData(key)).toEqual({candles:[{c:1}]});
});
