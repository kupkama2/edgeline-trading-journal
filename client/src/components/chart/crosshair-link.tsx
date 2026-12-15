/**
 * The crosshair across linked charts: while the pointer is over this chart, the others of its group show their
 * crosshair on the bar that holds the same time; when another chart of the group is pointed at, this one does.
 */
import { useEffect, type MutableRefObject } from "react";
import type { IChartApi, ISeriesApi, MouseEventParams, Time } from "lightweight-charts";
import { barAt, joinLink, sendLink, type LinkMember } from "@/lib/chart-link";

export function CrosshairLink({
  api,
  host,
  group,
  epoch,
}: {
  api: MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>;
  host: MutableRefObject<HTMLDivElement | null>;
  group: string;
  /** Bumped when the chart is built again: the handlers go on the new one. */
  epoch: number;
}) {
  useEffect(() => {
    const a = api.current;
    const el = host.current;
    if (!a || !el) return;
    const { chart, series } = a;
    // Only the chart under the pointer speaks: the crosshair set on the others must not echo back.
    let over = false;
    const me: LinkMember = {
      show: (time) => {
        if (over) return;
        try {
          if (time == null) return chart.clearCrosshairPosition();
          const data = series.data() as readonly { time: Time; close?: number }[];
          const i = barAt(
            data.map((d) => Number(d.time)),
            time,
          );
          const bar = i >= 0 ? data[i] : null;
          if (!bar || bar.close == null) return chart.clearCrosshairPosition();
          chart.setCrosshairPosition(bar.close, bar.time, series);
        } catch {
          /* the chart went first */
        }
      },
    };
    const leave = joinLink(group, me);
    const onMove = (p: MouseEventParams<Time>) => {
      if (over) sendLink(group, me, p.time != null ? Number(p.time) : null);
    };
    const enter = () => (over = true);
    const out = () => {
      over = false;
      sendLink(group, me, null);
    };
    chart.subscribeCrosshairMove(onMove);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", out);
    return () => {
      leave();
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", out);
      try {
        chart.unsubscribeCrosshairMove(onMove);
      } catch {
        /* removed with the chart */
      }
      if (over) sendLink(group, me, null);
    };
  }, [api, host, group, epoch]);
  return null;
}
