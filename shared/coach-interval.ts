/** Display only. Never infer the chart from trade duration, a trigger,
 * moving average, stop-close rule or a coach's usual timeframe. */
export const chartIntervals = ["5m","15m","1h","4h","1d"] as const;
export type ChartInterval = typeof chartIntervals[number];

export function coachInterval(value: unknown): ChartInterval | undefined {
  if (typeof value !== "string") return;
  const aliases:Record<string,ChartInterval> = {
    "5":"5m",m5:"5m","5m":"5m","15":"15m",m15:"15m","15m":"15m",
    "60":"1h","60m":"1h",h1:"1h","1h":"1h","240":"4h","240m":"4h",h4:"4h","4h":"4h",
    d:"1d",d1:"1d","1d":"1d",daily:"1d",
  };
  const key = value.trim().toLowerCase();
  return Object.hasOwn(aliases,key) ? aliases[key] : undefined;
}

type ChartSource = { chartTimeframe?:unknown; postId?:unknown; instrument?:unknown };
export function tradeInterval(trade:ChartSource,item?:ChartSource|null) {
  return coachInterval(trade.chartTimeframe) ??
    (typeof trade.postId==="string" && trade.postId && trade.postId===item?.postId && item?.instrument===trade.instrument
      ? coachInterval(item?.chartTimeframe) : undefined);
}
