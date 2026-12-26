import * as React from "react";
import { fmtCallPrice, type CoachTrade } from "@shared/call-sheet-view";
import { entryRange, entryText, initialStop, isInferred, laterTargets, ownOf, tradeLead } from "@shared/call-sheet-trades";
import type { OurTrade } from "./traders";

/** Prices use the same units as the chart. Propr's order controls show venue prices separately. */
export function CallLevels({ trade: t, ours, last }: { trade: CoachTrade; ours?: OurTrade | true; last?: number | null }): React.ReactElement {
  const lead = tradeLead(t);
  const own = ownOf(t);
  const firstStop = initialStop(t);
  const moved = firstStop != null && t.stop != null && firstStop !== t.stop;
  const price = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? fmtCallPrice(n, t.instrument || "") : "—";
  const zone = (lo: unknown, hi: unknown) =>
    typeof lo === "number" && typeof hi === "number" && hi !== lo ? `${price(lo)}–${price(hi)}` : price(lo);
  const targets = [...new Set(laterTargets(t))].filter((n) => n !== lead.target);
  const entry = entryText(t);
  const waiting = t.status === "planned";
  const entryZone = waiting && entryRange(t);
  const fill = ours && ours !== true ? ours : null;
  const field = (label: string, value: string, hint?: string, tone = "") => (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-sm font-semibold tabular-nums ${value === "—" ? "text-muted-foreground" : tone}`}>{value}</dd>
      {hint && <dd className="mt-1 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
  return (
    <section aria-label="Call levels" data-testid="call-levels">
      {ours && <p className="mb-1.5 text-xs font-medium text-muted-foreground">Call levels · chart prices</p>}
      <dl className="trade-levels grid grid-cols-2 gap-3 sm:grid-cols-4">
        {field(entryZone ? "Entry zone" : "Entry", entry || "—",
          own.entry != null ? "Your edit" : entry && !entryZone && isInferred(t, "entry") ? "Inferred" : undefined)}
        {field(moved ? "Moved stop" : "Stop", zone(t.stop, t.stopHigh),
          [moved && `Initial ${price(firstStop)}`, own.stop != null ? "Your edit" : lead.stopInferred && t.stop != null && "Inferred"].filter(Boolean).join(" · "), "text-loss")}
        {field(targets.length ? "Targets" : "Target", [zone(lead.target, t.targetHigh), ...targets.map(price)].join(" / "),
          own.target != null ? "Your edit" : lead.target != null && isInferred(t, "target") ? "Inferred" : undefined, "text-gain")}
        {waiting
          ? field("Trigger", lead.trigger ? `${lead.trigger.dir} ${price(lead.trigger.price)}` : "—")
          : t.status === "open" ? field("Last price", price(last)) : field("Exit", price(t.exit))}
      </dl>
      {fill && (
        <p className="mt-2 text-xs tabular-nums text-muted-foreground">
          Your position in chart prices · Fill {price(fill.entry)} · Stop {price(fill.stop)} · Target {price(fill.target)}
        </p>
      )}
    </section>
  );
}
