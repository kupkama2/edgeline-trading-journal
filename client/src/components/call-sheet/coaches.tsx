import { useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { setCoachTier, type CallSheet } from "@/lib/call-sheet";
import { CARRY_DAYS, INST_NAME, callDates, coachIds, coachName, dayDiff, isHidden, tierOf, type CallCtx, type CallDoc, type CoachTrade, type Tier } from "@shared/call-sheet-view";
import { newTradeIds, type CallFeed } from "@shared/call-sheet-stats";
import { BiasBadge, CoachTag, TradeLine, fmtCallDate, fmtCallTime, miniButton, safeLink } from "./record-bits";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a coach's id, for that coach alone. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
  /** The day shown, when the page has one chosen; the latest otherwise. */
  day?: string | null;
}

const TIERS: { id: Tier; label: string; title: string }[] = [
  { id: "t1", label: "Main", title: "Notifications and the main lists" },
  { id: "other", label: "Other", title: "On the page only, in its own section" },
  { id: "muted", label: "Muted", title: "Nothing: no notifications, hidden here, left off the chart" },
];

/** Which of the three a coach is: read by the hourly check and the chart task as well as this page. */
function TierPicker({ ctx, id }: { ctx: CallCtx; id: string }) {
  const [error, setError] = useState(false);
  const now = tierOf(ctx, id);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label={`How much of ${coachName(ctx, id)} to see`}>
        {TIERS.map((t) => (
          <button
            key={t.id}
            type="button"
            title={t.title}
            aria-pressed={now === t.id}
            onClick={() => {
              setError(false);
              setCoachTier(ctx, id, t.id).catch(() => setError(true));
            }}
            className={`px-2 py-1 text-[11px] font-medium ${now === t.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            data-testid={`button-tier-${t.id}-${id}`}
          >
            {t.label}
          </button>
        ))}
      </span>
      {error && <span className="text-[11px] text-loss">Couldn't save that.</span>}
    </span>
  );
}

function CoachCard({ ctx, id, call, trades, day, fresh, go, alone }: { ctx: CallCtx; id: string; call: CallDoc | null; trades: CoachTrade[]; day: string; fresh: ReadonlySet<string>; go: SectionProps["go"]; alone: boolean }) {
  const link = safeLink(call?.link);
  const group = ctx.sources[id]?.group;
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid={`card-coach-${id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">
            <CoachTag ctx={ctx} id={id} />
          </h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            {call && call.date < day && <span className="rounded bg-amber-500/15 px-1 py-px font-medium text-amber-500">From {fmtCallDate(call.date)}</span>}
            {call && <span className="rounded border border-border px-1 py-px">{call.format || "text"}</span>}
            <span>
              {group ?? ""}
              {call?.at ? `${group ? " · " : ""}${fmtCallTime(call.at)}` : ""}
            </span>
          </p>
        </div>
        <TierPicker ctx={ctx} id={id} />
      </div>
      {call?.headline && <p className={`text-sm font-medium leading-relaxed ${alone ? "" : "line-clamp-3"}`} title={alone ? undefined : call.headline}>{call.headline}</p>}
      {(call?.items ?? []).map((it, i) => {
        const plan = Array.isArray(it.plan) ? (it.plan as unknown[]).map(String) : [];
        const levels = it.levels ?? [];
        const estimated = levels.filter((l) => l.confidence === "check").length;
        const notes = (
          <>
            {it.context && <p className="text-xs leading-relaxed text-muted-foreground">{it.context}</p>}
            {plan.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
                {plan.map((p, n) => (
                  <li key={n}>{p}</li>
                ))}
              </ul>
            )}
          </>
        );
        return (
          <div key={`${it.instrument}-${i}`} className={`space-y-1.5 border-t border-border ${alone ? "pt-3" : "pt-2"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => go("symbols", it.instrument)} className="text-sm font-semibold hover:text-primary hover:underline" title={`Open ${it.instrument} and its chart`}>
                {INST_NAME[it.instrument] ?? it.instrument}
              </button>
              <BiasBadge bias={it.bias} />
              {/* Where the levels are is drawn on the symbol's chart, not written here. */}
              {levels.length > 0 && (
                <button type="button" onClick={() => go("symbols", it.instrument)} className="ml-auto text-[11px] font-medium text-primary hover:underline" data-testid={`button-coach-levels-${id}-${it.instrument}`}>
                  {levels.length} {levels.length === 1 ? "level" : "levels"}
                  {estimated > 0 ? `, ${estimated} to check` : ""} on the chart →
                </button>
              )}
            </div>
            {alone ? (
              notes
            ) : (it.context || plan.length > 0) ? (
              <details className="group">
                <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">Notes and plan</summary>
                <div className="mt-1.5 space-y-1.5">{notes}</div>
              </details>
            ) : null}
          </div>
        );
      })}
      {trades.length > 0 && (
        <div className="border-t border-border pt-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Recent trades</span>
          {trades.map((t) => (
            <TradeLine key={t.id} ctx={ctx} t={t} isNew={fresh.has(t.id)} onOpen={(tid) => go("traders", `trade:${tid}`)} compact={!alone} />
          ))}
        </div>
      )}
      {typeof call?.missing === "string" && call.missing && <p className="rounded border border-dashed border-border px-2 py-1.5 text-xs text-muted-foreground">{call.missing}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1">
        <button type="button" className={miniButton} onClick={() => go("traders", id)} data-testid={`button-coach-record-${id}`}>
          Full record: all trades and levels →
        </button>
        {!alone && (
          <button type="button" className={miniButton} onClick={() => go("coaches", id)}>
            This coach alone
          </button>
        )}
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline">
            {call?.format === "video" ? "Watch the call" : "Open the post"}
            <ArrowUpRight className="h-3 w-3" />
          </a>
        )}
      </div>
    </Card>
  );
}

/** Coach by coach: the latest call each made, in their words, and their last few trades. */
export default function CoachesSection({ sheet, arg, go, day: chosen }: SectionProps) {
  const ctx = sheet.ctx;
  const day = chosen || callDates(ctx.calls)[0] || new Date(ctx.now).toISOString().slice(0, 10);
  const fresh = useMemo(() => newTradeIds(sheet.data?.meta.feed as CallFeed | undefined, new Set<string>(sheet.data?.meta.dismissed?.keys ?? [])), [sheet.data]);
  const all = coachIds(ctx);
  const only = arg && all.includes(arg) ? arg : null;
  const cards = (only ? [only] : all)
    .filter((id) => only || !isHidden(ctx, id))
    .map((id) => {
      const call =
        ctx.calls
          .filter((c) => c.source === id && c.date <= day && dayDiff(day, c.date) <= CARRY_DAYS)
          .sort((a, b) => b.date.localeCompare(a.date) || String(b.at ?? "").localeCompare(String(a.at ?? "")))[0] ?? null;
      const trades = ctx.trades
        .filter((t) => t.source === id && String(t.date) <= day)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)))
        .slice(0, only ? 12 : 3);
      return { id, call, trades };
    })
    .filter((c) => only || c.call || c.trades.length)
    // Main coaches first; within each, the most recent call first.
    .sort((a, b) => Number(tierOf(ctx, b.id) === "t1") - Number(tierOf(ctx, a.id) === "t1") || String(b.call?.at ?? b.call?.date ?? "").localeCompare(String(a.call?.at ?? a.call?.date ?? "")));
  const muted = all.filter((id) => ctx.tiers[id] === "muted");
  const quiet = only ? [] : all.filter((id) => !isHidden(ctx, id) && !cards.some((c) => c.id === id));

  return (
    <div className="space-y-4">
      {only && (
        <nav className="flex flex-wrap items-center gap-1.5" aria-label="Coaches">
          <button type="button" className={miniButton} onClick={() => go("coaches")} data-testid="button-coaches-all">
            ← All coaches
          </button>
        </nav>
      )}
      {cards.length ? (
        <div className={`grid items-start gap-4 ${only ? "" : "lg:grid-cols-2"}`}>
          {cards.map((c) => (
            <CoachCard key={c.id} ctx={ctx} id={c.id} call={c.call} trades={c.trades} day={day} fresh={fresh} go={go} alone={!!only} />
          ))}
        </div>
      ) : (
        <div className="py-16 text-center">
          <h2 className="text-base font-medium">Nothing from the coaches around {fmtCallDate(day)}</h2>
          <p className="mt-1 text-sm text-muted-foreground">Calls and trades show up here after the next check.</p>
        </div>
      )}
      {quiet.length > 0 && (
        <Card className="p-4" data-testid="card-coaches-quiet">
          <h2 className="text-sm font-semibold">Quiet lately</h2>
          <p className="mb-2 text-xs text-muted-foreground">No call in the last {CARRY_DAYS} days and no trade.</p>
          <div className="space-y-2">
            {quiet.map((id) => (
              <div key={id} className="flex flex-wrap items-center justify-between gap-2">
                <CoachTag ctx={ctx} id={id} className="text-sm" />
                <TierPicker ctx={ctx} id={id} />
              </div>
            ))}
          </div>
        </Card>
      )}
      {!only && muted.length > 0 && (
        <Card className="p-4" data-testid="card-coaches-muted">
          <h2 className="text-sm font-semibold">Muted</h2>
          <p className="mb-2 text-xs text-muted-foreground">Left out of every list here, of the notifications and of the chart. Their record is kept.</p>
          <div className="space-y-2">
            {muted.map((id) => (
              <div key={id} className="flex flex-wrap items-center justify-between gap-2">
                <CoachTag ctx={ctx} id={id} className="text-sm" />
                <TierPicker ctx={ctx} id={id} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
