/**
 * Every account's trades in the Terminal's trades card, open ones first: all of them, his own, the coaches' on
 * Hyperliquid, or a prop account's. A line puts its trade on the chart; the same line again takes it off.
 */
import { useMemo, useState } from "react";
import { PairLines, pairsElsewhere } from "@/components/all-open";
import { SymbolIcon } from "@/components/symbol-icon";
import { EntryGap } from "@/components/trade-range";
import { useAllTrades } from "@/lib/data";
import { tradeView, type Row } from "@/lib/home-trade";
import { scopedKey } from "@/lib/scoped-storage";
import type { TradeView } from "@/lib/terminal-trade";
import { useHlStatus } from "@/lib/terminal-hl";
import { groupsIn, inGroup, notShown, openedOf } from "@/lib/trade-list";
import { bookOf, useHomeRows } from "@/pages/trading-home";
import { fmtMoney, fmtR } from "@shared/metrics";

const KEY = "edgeline.terminal.trades-group.v1";
const readGroup = () => {
  try {
    return localStorage.getItem(scopedKey(KEY)) || null;
  } catch {
    return null;
  }
};

export default function AllTrades({ here, shown, onPick, onOpen }: {
  /** The names of the market whose own trades the card shows above. */
  here: string[];
  /** The trade on the chart. */
  shown: string | null;
  onPick: (view: TradeView, row: Row) => void;
  /** Another market, by its name. */
  onOpen: (market: string) => void;
}) {
  const { board, isPublic, positions, orders, loading, issues } = useHomeRows(true);
  const journal = useAllTrades().data;
  // The card above trades the first Hyperliquid account.
  const owner = useHlStatus().data?.accounts[0]?.name ?? null;
  const [picked, setPicked] = useState(readGroup);
  const pick = (name: string | null) => {
    setPicked(name);
    try {
      localStorage.setItem(scopedKey(KEY), name ?? "");
    } catch {
      /* remembered only where storage works */
    }
  };
  const pairs = useMemo(() => pairsElsewhere(journal ?? [], here), [journal, here]);
  if (isPublic) return <p className="px-3 py-2.5 text-[12px] text-muted-foreground">Account details are hidden in public mode.</p>;
  const book = bookOf(positions, orders, board);
  const groups = groupsIn([...book.open, ...book.waiting]);
  // The one remembered may have nothing on now.
  const group = picked && groups.includes(picked) ? picked : null;
  const legs = new Set(pairs.flat().map((t) => `journal:${t.id}`));
  const listed = (rows: Row[]) => notShown(inGroup(rows, group), here, owner, legs);
  const lists = [{ name: "Open", rows: listed(book.open), waits: false }, { name: "Waiting", rows: listed(book.waiting), waits: true }];
  // One read from its trading account's own book is known by the desk's id.
  const legsIn = new Set(inGroup(positions, group).flatMap((r) => [...(r.refs ?? []), `journal:${r.desk?.id}`]));
  const shownPairs = pairs.filter((x) => group == null || x.some((t) => legsIn.has(`journal:${t.id}`)));
  const none = !shownPairs.length && lists.every((g) => !g.rows.length);
  return (
    <div className="border-t border-border/60 pb-1 text-[12px]" data-testid="all-trades">
      {groups.length > 1 && (
        <div role="group" aria-label="Whose trades" className="flex flex-wrap gap-1 px-2 pt-2">
          {[null, ...groups].map((name) => (
            <button key={name ?? "all"} type="button" aria-pressed={group === name} onClick={() => pick(name)} className={`rounded-md px-2 py-1 font-medium ${group === name ? "bg-secondary" : "text-muted-foreground hover:text-foreground"}`}>
              {name ?? "All"}
            </button>
          ))}
        </div>
      )}
      {issues.length > 0 && <p role="status" className="px-3 pt-2 text-amber-500">No fresh answer: {issues.join(", ")}</p>}
      {none && <p className="px-3 py-2.5 text-muted-foreground">{loading ? "Checking accounts…" : "No other trades"}</p>}
      {lists.map(({ name, rows, waits }) => (
        <section key={name} aria-label={name}>
          {(rows.length > 0 || (!waits && shownPairs.length > 0)) && <h3 className="px-3 pb-1 pt-2.5 font-medium">{name} <span className="font-normal text-muted-foreground">{rows.length + (waits ? 0 : shownPairs.length)}</span></h3>}
          {rows.map((r) => {
            const view = tradeView(r, waits);
            const on = shown === r.key;
            const by = openedOf(r, board);
            const says = [by.who, by.where].filter(Boolean).join(" · ");
            return (
              <button key={r.key} type="button" aria-pressed={on} onClick={() => onPick(view, r)} title={on ? "Take it off the chart" : "Show it on the chart"}
                className={`grid w-full grid-cols-[minmax(0,1fr)_44px_minmax(0,1.2fr)_64px] items-center gap-2 px-3 py-2 text-left tabular-nums transition-colors hover:bg-secondary/60 ${on ? "bg-secondary" : ""}`} data-testid={`all-trades-${r.key}`}>
                <span className="flex min-w-0 items-center gap-2"><SymbolIcon symbol={r.market} size={16} /><b className="truncate font-medium">{r.market}</b></span>
                <span className={`capitalize ${view.side === "long" ? "text-gain" : "text-loss"}`}>{view.side}</span>
                <span className="truncate text-muted-foreground" title={says}>{says}</span>
                <span className="text-right">
                  {waits ? <EntryGap entry={r.price} mark={r.mark} /> : r.r != null ? <b className={`font-medium ${r.r > 0 ? "text-gain" : r.r < 0 ? "text-loss" : ""}`}>{fmtR(r.r)}</b> : r.pnl != null ? <b className={`font-medium ${r.pnl > 0 ? "text-gain" : r.pnl < 0 ? "text-loss" : ""}`}>{fmtMoney(r.pnl)}</b> : "—"}
                </span>
              </button>
            );
          })}
          {!waits && <PairLines pairs={shownPairs} onOpen={onOpen} />}
        </section>
      ))}
    </div>
  );
}
