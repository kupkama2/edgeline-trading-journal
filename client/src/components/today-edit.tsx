/**
 * Today's open and waiting trades, several at once: those picked merged into one trade (same market and side),
 * their limits paused (off the book, still waiting), put back, or pulled for good.
 */
import { useState } from "react";
import { apiRequest } from "@/lib/queryClient";
import { useUpdateTrade } from "@/lib/data";
import { useHlAct } from "@/lib/terminal-hl";
import type { TradeWithTags } from "@shared/schema";

type Act = "merge" | "pause" | "resume" | "pull";

/** What can be done to the trades picked, and why not when it cannot. */
export function editable(picked: TradeWithTags[]): Record<Act, number> {
  const waiting = picked.filter((t) => t.status === "pending");
  const same = picked.length > 1 && picked.every((t) => t.symbol === picked[0].symbol && t.direction === picked[0].direction);
  const sets = new Set(picked.map((t) => (t as any).setId ?? `t${t.id}`));
  return {
    merge: same && sets.size > 1 ? picked.length : 0,
    pause: waiting.filter((t) => t.account && !(t as any).pausedAt).length,
    resume: waiting.filter((t) => t.account && (t as any).pausedAt).length,
    pull: waiting.length,
  };
}

/** `single` is the bar under one opened row: no count and no merge, only what can be done to that trade. */
export function TodayEditBar({ picked, onDone, single = false }: { picked: TradeWithTags[]; onDone: () => void; single?: boolean }) {
  const update = useUpdateTrade();
  const hl = useHlAct();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const can = editable(picked);

  const run = async (act: Act) => {
    setBusy(true);
    setErr(null);
    const failed: string[] = [];
    try {
      if (act === "merge") {
        const key = picked.map((t) => (t as any).setId as string | null).find(Boolean) ?? `set:${Date.now().toString(36)}`;
        for (const t of picked) if ((t as any).setId !== key) await update.mutateAsync({ id: t.id, trade: { setId: key } as any });
      } else {
        for (const t of picked) {
          if (t.status !== "pending") continue;
          const paused = !!(t as any).pausedAt;
          try {
            if (act === "pull") {
              // A limit on the venue comes off the book; one only in the journal is marked as never filled.
              if (t.account) await hl.mutateAsync({ act: "cancel", tradeId: t.id });
              else await apiRequest("PATCH", `/api/trades/${t.id}`, { trade: { status: "cancelled" } });
            } else if (t.account && (act === "pause" ? !paused : paused)) await hl.mutateAsync({ act, tradeId: t.id });
          } catch (e: any) {
            failed.push(`${t.symbol} ${t.entryPrice}: ${String(e?.message ?? e).replace(/^\d+:\s*/, "")}`);
          }
        }
      }
    } catch (e: any) {
      failed.push(String(e?.message ?? e).replace(/^\d+:\s*/, ""));
    }
    setBusy(false);
    setArmed(false);
    if (failed.length) setErr(failed.join("; "));
    else onDone();
  };

  const btn = "rounded px-2 py-1 text-[12px] font-medium disabled:opacity-40";
  return (
    <div className={single ? "flex flex-wrap items-center gap-2 text-xs" : "flex flex-wrap items-center gap-2 rounded-md border border-sky-500/40 bg-sky-500/5 px-3 py-2 text-xs"} data-testid={single ? "today-row-acts" : "today-edit-bar"}>
      {!single && <span className="text-muted-foreground">{picked.length ? `${picked.length} picked` : "Pick trades"}</span>}
      <button type="button" hidden={single} disabled={busy || !can.merge} onClick={() => void run("merge")} className={`${btn} bg-primary text-primary-foreground`} title="One trade: same market and side" data-testid="button-edit-merge">
        Merge
      </button>
      <button type="button" disabled={busy || !can.pause} onClick={() => void run("pause")} className={`${btn} border border-border text-primary`} title="Off the book, still waiting" data-testid="button-edit-pause">
        Pause
      </button>
      {can.resume > 0 && (
        <button type="button" disabled={busy} onClick={() => void run("resume")} className={`${btn} border border-border text-primary`} data-testid="button-edit-resume">
          Resume
        </button>
      )}
      {armed ? (
        <button type="button" disabled={busy} onClick={() => void run("pull")} className={`${btn} bg-loss text-white`} data-testid="button-edit-pull-confirm">
          {busy ? "Pulling…" : `Pull ${can.pull} for good`}
        </button>
      ) : (
        <button type="button" disabled={busy || !can.pull} onClick={() => setArmed(true)} className={`${btn} border border-border text-loss`} title="Cancel the limits" data-testid="button-edit-pull">
          Pull
        </button>
      )}
      {busy && <span className="text-muted-foreground">Working…</span>}
      {err && <span className="text-loss">{err}</span>}
    </div>
  );
}
