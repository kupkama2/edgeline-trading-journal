/**
 * Limits placed together are one trade (trades.setId). On a waiting or open trade's page: the limits it is made
 * of, one taken out of the set, or another waiting limit on the same market and side joined to it.
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useAllTrades, useUpdateTrade } from "@/lib/data";
import type { TradeWithTags } from "@shared/schema";

const px = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: x >= 1000 ? 2 : x >= 1 ? 4 : 6 });
const setOf = (t: { setId?: string | null }) => t.setId ?? null;

export function TradeSetCard({ trade }: { trade: TradeWithTags }) {
  const all = useAllTrades().data ?? [];
  const update = useUpdateTrade();
  const mine = setOf(trade as any);
  const live = (t: TradeWithTags) => t.status === "pending" || t.status === "open";
  const members = useMemo(() => (mine ? all.filter((t) => setOf(t as any) === mine && live(t)) : [trade]).sort((a, b) => Number(b.status === "open") - Number(a.status === "open")), [all, mine, trade]);
  // What could join: another waiting or open trade on the same market and side, not already in this set.
  const others = useMemo(
    () => all.filter((t) => t.id !== trade.id && live(t) && t.symbol === trade.symbol && t.direction === trade.direction && (!mine || setOf(t as any) !== mine)),
    [all, trade, mine],
  );
  const [pick, setPick] = useState("");
  if (members.length < 2 && !others.length) return null;

  const save = (id: number, setId: string | null) => update.mutateAsync({ id, trade: { setId } as any });
  const join = async (id: number) => {
    const other = all.find((t) => t.id === id);
    if (!other) return;
    const key = mine ?? setOf(other as any) ?? `set:${Date.now().toString(36)}`;
    // Joining a trade that is itself in a set brings its whole set.
    const theirs = setOf(other as any);
    const moving = theirs ? all.filter((t) => setOf(t as any) === theirs && live(t)) : [other];
    for (const t of [...(mine ? [] : [trade]), ...moving]) if (setOf(t as any) !== key) await save(t.id, key);
    setPick("");
  };
  const split = async (id: number) => {
    await save(id, null);
    // A set left with one limit is no set.
    const rest = members.filter((t) => t.id !== id);
    if (rest.length === 1) await save(rest[0].id, null);
  };

  return (
    <div className="space-y-1.5 rounded-md border border-border p-3 text-xs" data-testid="trade-set">
      {members.length > 1 && (
        <>
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">One trade · {members.length} orders</p>
          {members.map((t) => (
            <div key={t.id} className="flex items-center gap-3 font-mono tabular-nums" data-testid={`trade-set-${t.id}`}>
              <span className="w-24 text-right">{px(t.entryPrice)}</span>
              <span className="w-20 text-right text-muted-foreground">{px(t.size)}</span>
              <span className="w-14 text-muted-foreground">{t.status === "open" ? "filled" : "waiting"}</span>
              {t.id === trade.id ? (
                <span className="text-muted-foreground">this one</span>
              ) : (
                <Link href={`/trade/${t.id}`} className="text-primary hover:underline">
                  open
                </Link>
              )}
              <button type="button" disabled={update.isPending} onClick={() => void split(t.id)} className="ml-auto text-primary hover:underline disabled:opacity-50" data-testid={`button-split-${t.id}`}>
                Split off
              </button>
            </div>
          ))}
        </>
      )}
      {others.length > 0 && (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">Join with</span>
          <select value={pick} onChange={(e) => setPick(e.target.value)} className="rounded border border-border bg-background px-1 py-0.5 font-mono text-[11px]" data-testid="select-join">
            <option value="">—</option>
            {others.map((t) => (
              <option key={t.id} value={t.id}>
                {px(t.entryPrice)} · {t.status === "open" ? "filled" : "waiting"}
              </option>
            ))}
          </select>
          <button type="button" disabled={!pick || update.isPending} onClick={() => void join(Number(pick))} className="rounded bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground disabled:opacity-40" data-testid="button-join">
            Join
          </button>
        </div>
      )}
      {update.isError && <p className="text-bear">{String((update.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
    </div>
  );
}
