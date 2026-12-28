/**
 * Price alerts of the market on screen: a level and the reader's own words, sent to their Telegram when the
 * price gets there. No panel of their own: they are dotted lines on the chart with a bell, made and removed from
 * the chart's right-click menu (on a drawn line or a level, at that line's price).
 */
import { useEffect, useMemo } from "react";
import type { AlertFeed } from "@shared/telegram-text";
import type { ContextLevel } from "@shared/terminal-levels";
import { useAddAlert, usePriceAlerts, useRemoveAlert } from "@/lib/terminal-hl";
import { useToast } from "@/hooks/use-toast";

export const ALERT_SRC = "alert";

export interface ChartAlerts {
  /** Saves an alert at this price with the reader's words; resolves once saved. */
  add: (price: number, text: string) => Promise<void>;
  /** Removes the alert at (or nearest to) this price. */
  remove: (price: number) => void;
}

export function usePriceAlertsOnChart(coin: string | null, feed: AlertFeed, last: number | null, onLines: (l: ContextLevel[]) => void): ChartAlerts | undefined {
  const { toast } = useToast();
  const q = usePriceAlerts();
  const add = useAddAlert();
  const remove = useRemoveAlert();
  const mine = useMemo(() => (coin ? (q.data?.alerts ?? []).filter((a) => a.coin === coin && a.feed === feed) : []), [q.data, coin, feed]);
  const sig = mine.map((a) => `${a.id}|${a.price}|${a.text}|${a.closeTf ?? ""}`).join(",");
  useEffect(
    () => onLines(mine.map((a) => ({ price: a.price, priceHigh: null, title: [a.closeTf ? `${a.closeTf} close` : "", a.text.slice(0, 24)].filter(Boolean).join(" · "), color: "#B2B5BE", fade: 1, dashed: false, dotted: true, zone: false, box: false, src: ALERT_SRC }))),
    [sig], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => onLines([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!coin) return undefined;
  return {
    add: async (price, text) => {
      if (last == null) {
        toast({ title: "Alert not saved", description: "No live price yet.", variant: "destructive" });
        throw new Error("no price");
      }
      try {
        await add.mutateAsync({ coin, feed, price, last, text });
        if (q.data && !q.data.telegram) toast({ title: "Alert saved", description: "Telegram is not set up on the server, so it will not reach you." });
      } catch (err) {
        toast({ title: "Alert not saved", description: String((err as Error)?.message ?? err).slice(0, 200), variant: "destructive" });
        throw err;
      }
    },
    remove: (price) => {
      const near = [...mine].sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];
      if (near) remove.mutate(near.id);
    },
  };
}
