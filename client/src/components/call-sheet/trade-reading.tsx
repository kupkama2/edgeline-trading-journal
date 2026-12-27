import { tradeReading } from "@shared/trade-reading";
import { callProgress } from "@/lib/call-progress";
import { fmtCallPrice } from "@shared/call-sheet-view";
import { fmtCallTime } from "./record-bits";
import type { CoachTrade } from "@shared/call-sheet-view";
import { AuditButton } from "./audit";

/** Where the levels come from and what became of them; the condition is with the owner's review. */
export function SetupReading({ t, touches }: { t: CoachTrade; touches?: Parameters<typeof callProgress>[1] }) {
  const { label, ladder } = tradeReading(t);
  const { state, timeline } = callProgress(t, touches);
  const moves = [
    ladder.length &&
      (Array.isArray(t.filled) ? ladder.filter((l) => l.filled).length + "/" + ladder.length + " entries filled" : ladder.length + " entry levels"),
    state,
  ].filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="setup-reading">
      <div className="min-w-0 flex-1 basis-64 space-y-1 [overflow-wrap:anywhere]">
        {label && <div className="font-medium">{label}</div>}
        {moves.length > 0 && <div className="text-muted-foreground">{moves.join(" · ")}</div>}
      </div>
      {timeline.length > 0 && (
        <details className="order-last w-full">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Timeline · {timeline.length}</summary>
          <ol className="mt-1 divide-y divide-border/60">
            {timeline.map((e, i) => (
              <li className="flex flex-wrap items-baseline gap-x-3 py-1 tabular-nums" key={i}>
                <time className="text-muted-foreground">{fmtCallTime(e.time / 1000)}</time>
                <span className="w-14 text-muted-foreground">{e.source}</span>
                <span>{e.what}</span>
                {e.price != null && <b>{fmtCallPrice(e.price, t.instrument)}</b>}
                {e.text && <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{e.text}</span>}
              </li>
            ))}
          </ol>
        </details>
      )}
      <AuditButton id={t.id} instrument={t.instrument || ""} />
    </div>
  );
}
