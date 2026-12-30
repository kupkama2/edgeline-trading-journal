/** Propr's trades on Ownit, on the Propr page: Start, Stop and one line a trade. */
import { riskNow } from "@shared/ownit-follow";
import { useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { fmtFees } from "@shared/metrics";
import { coachName } from "@shared/call-sheet-view";
import { readOwnit, useOwnitBridge } from "@/lib/ownit-bridge";
import { isRunning, ownitProblem, useFollow, watchProblem } from "@/components/ownit-runner";
import { FOLLOW_URL, runnerId, startFollow, stopFollow } from "@/lib/ownit-runner";
import { plain } from "@/components/propr-act";
import { SideWord, fmtCallTime } from "@/components/call-sheet/record-bits";

const STATE = { new: "sending", sent: "sending", resting: "waiting", open: "open", done: "done" } as const;
const button = "rounded-md border px-3 py-2 text-xs font-medium disabled:opacity-50";

export function OwnitPanel({ ctx }: { ctx: Parameters<typeof coachName>[0] }) {
  const qc = useQueryClient();
  const bridge = useOwnitBridge();
  const { data: d, isError } = useFollow();
  const blocked = useSyncExternalStore(watchProblem, ownitProblem, ownitProblem);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!d) return isError ? <p className="text-xs text-loss">Ownit's trades could not be read.</p> : null;
  const press = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await what();
    } catch (e) {
      setErr(plain(e));
    }
    await qc.invalidateQueries({ queryKey: [FOLLOW_URL] });
    setBusy(false);
  };
  const start = async () => {
    const seen = await readOwnit();
    if ("text" in seen) throw new Error(seen.text);
    await startFollow(seen.snap);
  };
  const here = d.runner != null && d.runner === runnerId();
  const live = d.trades.filter((t) => t.state !== "done");
  const old = isRunning(d) && (d.readAt == null || Date.now() - d.readAt > 5 * 60_000);
  // Why it cannot be started in this browser.
  const needs = !bridge ? "Needs the Trade Ticket add-on" : !bridge.read ? "Needs add-on 0.23" : !bridge.submit ? "\"Submit automatically\" is off in the add-on" : null;
  const wrong = err ?? d.halted ?? d.note ?? (here ? blocked : null);
  return (
    <section className="space-y-1" data-testid="ownit-follow">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Ownit <span className="font-normal normal-case tracking-normal">{d.on ? "Automation on" : live.length ? "Managing existing trades" : "Automation off"}</span>
        </h3>
        {old && <span className="text-xs text-amber-500">{d.readAt ? `read ${fmtCallTime(d.readAt / 1000)}` : "not read yet"}</span>}
        <span className="ml-auto flex items-center gap-2">
          {needs && !d.on && <span className="text-xs text-muted-foreground">{needs}</span>}
          {d.on && !here && !needs && (
            <button type="button" disabled={busy} onClick={() => press(start)} className={`${button} border-border hover:bg-secondary`} data-testid="ownit-here">Run in this browser</button>
          )}
          {d.on ? (
            <button type="button" disabled={busy} onClick={() => press(stopFollow)} className={`${button} border-border hover:bg-secondary`} data-testid="ownit-stop" title="Cancel waiting entries and keep managing existing positions">Stop new entries</button>
          ) : (
            <button type="button" disabled={busy || !!needs} onClick={() => press(start)} className={`${button} border-primary bg-primary text-primary-foreground`} data-testid="ownit-start">Start Ownit</button>
          )}
        </span>
      </div>
      {wrong && <p className="text-xs text-loss" data-testid="ownit-problem">{wrong}</p>}
      {live.map((t) => (
        <div key={`${t.id}@${t.at}`} className="flex items-center gap-3 px-1 py-1.5 text-sm tabular-nums" data-testid={`ownit-row-${t.id}`}>
          <span className="w-28 shrink-0 truncate text-muted-foreground max-sm:hidden">{coachName(ctx, t.source)}</span>
          <span className="w-16 shrink-0 truncate font-medium">{t.coin.replace(/^.*:/, "")}</span>
          <span className="w-12 shrink-0"><SideWord side={t.long ? "long" : "short"} /></span>
          <span className="w-16 shrink-0 text-right">{t.bare ? "Check SL" : fmtFees(riskNow(t))}</span>
          <span className={`ml-auto truncate text-right ${t.why || t.bare ? "text-amber-500" : "text-muted-foreground"}`} title={t.why}>{t.why ?? (t.bare ? "Stop unconfirmed" : STATE[t.state])}</span>
        </div>
      ))}
    </section>
  );
}
