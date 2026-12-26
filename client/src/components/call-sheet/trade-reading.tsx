import { tradeReading } from "@shared/trade-reading";
import { tradeEvents } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { AuditButton } from "./audit";

/** Where the levels come from and what became of them; the condition is with the owner's review. */
export function SetupReading({ t }: { t: CoachTrade }) {
  const { label, ladder } = tradeReading(t);
  const events = tradeEvents(t);
  const profits = events.filter(e => e.kind === "tp").length;
  const stops = events.filter(e => e.kind === "stop").length;
  const moves = [
    ladder.length && (Array.isArray(t.filled) ? ladder.filter(l => l.filled).length + "/" + ladder.length + " entries filled" : ladder.length + " entry levels"),
    profits && profits + (profits === 1 ? " profit take" : " profit takes"),
    stops && stops + (stops === 1 ? " stop update" : " stop updates"),
  ].filter(Boolean);
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="setup-reading">
    <div className="min-w-0 flex-1 basis-64 space-y-1 [overflow-wrap:anywhere]">
      {label && <div className="font-medium">{label}</div>}
      {moves.length > 0 && <div className="text-muted-foreground">{moves.join(" · ")}</div>}
    </div>
    <AuditButton id={t.id} instrument={t.instrument || ""} />
  </div>;
}
