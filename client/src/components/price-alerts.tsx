/**
 * Price alerts of the market on screen: a level and the reader's own words, sent to their Telegram when the
 * price gets there. One line each; a click on a line asks once, a second click removes it.
 */
import { useEffect, useMemo, useState } from "react";
import type { ContextLevel } from "@shared/terminal-levels";
import { useAddAlert, usePriceAlerts, useRemoveAlert, useTestTelegram } from "@/lib/terminal-hl";
import { useToast } from "@/hooks/use-toast";

const field = "min-w-0 rounded border border-border/60 bg-background px-2 py-1 font-mono text-[12px] outline-none focus:border-primary";
export const ALERT_SRC = "alert";

export function PriceAlerts({ coin, last, at, onLines }: { coin: string; last: number | null; /** A price picked on the chart ("Alert here"), with a counter so the same price twice still lands. */ at: { price: number; n: number } | null; onLines: (l: ContextLevel[]) => void }) {
  const { toast } = useToast();
  const q = usePriceAlerts();
  const add = useAddAlert();
  const remove = useRemoveAlert();
  const test = useTestTelegram();
  const mine = useMemo(() => (q.data?.alerts ?? []).filter((a) => a.coin === coin).sort((a, b) => b.price - a.price), [q.data, coin]);
  const [price, setPrice] = useState("");
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<number | null>(null);
  useEffect(() => {
    if (at) setPrice(String(Number(at.price.toPrecision(6))));
  }, [at]);
  const sig = mine.map((a) => `${a.id}|${a.price}|${a.text}`).join(",");
  useEffect(
    () => onLines(mine.map((a) => ({ price: a.price, priceHigh: null, title: a.text ? `alert · ${a.text.slice(0, 24)}` : "alert", color: "#B2B5BE", fade: 1, dashed: false, dotted: true, zone: false, box: false, src: ALERT_SRC }))),
    [sig], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => onLines([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  const p = Number(price);
  const ok = price.trim() !== "" && Number.isFinite(p) && p > 0 && last != null;
  return (
    <div className="space-y-1.5 bg-card p-3" data-testid="price-alerts">
      <div className="flex items-center gap-2 text-[12px]">
        <span className="font-medium">Alerts</span>
        {q.data && !q.data.telegram ? (
          <span className="text-amber-500" data-testid="alerts-no-telegram">Telegram is not set up on the server</span>
        ) : (
          <button
            type="button"
            className="ml-auto text-sky-400 hover:underline"
            onClick={() => test.mutateAsync().then(() => toast({ title: "Test sent to Telegram" })).catch((err) => toast({ title: "Telegram did not take it", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" }))}
            data-testid="alerts-test"
          >
            test
          </button>
        )}
      </div>
      {mine.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => (asked === a.id ? remove.mutate(a.id) : setAsked(a.id))}
          onMouseLeave={() => setAsked(null)}
          className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-2 rounded px-1 py-0.5 text-left font-mono text-[12px] hover:bg-secondary/60"
          data-testid={`alert-${a.id}`}
        >
          <span>{a.side === "above" ? "↑" : "↓"} {a.price}</span>
          <span className="truncate text-muted-foreground">{asked === a.id ? "click again to remove" : a.text}</span>
        </button>
      ))}
      <form
        className="grid grid-cols-[84px_minmax(0,1fr)_auto] gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          add
            .mutateAsync({ coin, price: p, last: last!, text })
            .then(() => {
              setPrice("");
              setText("");
            })
            .catch((err) => toast({ title: "Alert not saved", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" }));
        }}
      >
        <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="price" inputMode="decimal" className={`${field} text-right`} data-testid="alert-price" />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="what to tell you" maxLength={300} className={field} data-testid="alert-text" />
        <button type="submit" disabled={!ok || add.isPending} className="rounded bg-secondary px-2 text-[12px] font-medium hover:bg-secondary/70 disabled:opacity-40" data-testid="alert-add">
          Add
        </button>
      </form>
    </div>
  );
}
