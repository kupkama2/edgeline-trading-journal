import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useDailyNotes, useMarks, useMistakeTags, useSaveDailyNote, useTrades } from "@/lib/data";
import { useGuardRails } from "@/lib/prefs";
import { store } from "@/lib/scoped-storage";
import type { SessionResponse } from "@/components/login-gate";
import type { CalendarEvent } from "@shared/calendar";
import type { MoveEvent } from "@shared/position-moves";
import { edgeScore } from "@shared/edge-score";
import { fmtR } from "@shared/metrics";
import { todayBoard, type Tally } from "@shared/today";

/**
 * Home under the V3 layout: everything the session needs at a glance, and
 * nothing that needs a click to be read. What is open and what it risks,
 * the day's plan and events, the score, and the way into the once-a-day
 * round of the portfolio pages.
 *
 * In R throughout, and no price is written without its chart: a level on
 * its own is a number to misread, so levels stay on the trade's chart.
 */
const localDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA");
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const tone = (r: number | null | undefined) => (r == null || r === 0 ? "text-muted-foreground" : r > 0 ? "text-emerald-400" : "text-loss");
/** A size of risk, not a result: no sign. */
const risk = (r: number) => `${r.toFixed(1)}R`;
/** A closed trade's day: today, a weekday within the week, a date before that. */
const closedOn = (iso: string, now: number) => {
  const at = new Date(iso).getTime();
  if (localDay(at) === localDay(now)) return "today";
  return now - at < 6 * 86400_000 ? new Date(at).toLocaleDateString([], { weekday: "short" }) : new Date(at).toLocaleDateString([], { day: "numeric", month: "short" });
};
const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</h2>;

function Tile({ label, value, sub, cls = "" }: { label: string; value: string; sub: string; cls?: string }) {
  return (
    <Card className="border-card-border bg-card px-3 py-2.5">
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`font-mono text-xl font-semibold leading-tight ${cls}`}>{value}</p>
      <p className="text-[11px] text-muted-foreground">{sub}</p>
    </Card>
  );
}
const tally = (t: Tally) => ({ value: t.trades ? fmtR(t.r, 1) : "0R", sub: `${t.trades} ${t.trades === 1 ? "trade" : "trades"}`, cls: t.trades ? tone(t.r) : "text-muted-foreground" });

/** The day's plan: the day's own note, written here and read here all session. */
function Plan({ day }: { day: string }) {
  const { data: notes } = useDailyNotes();
  const save = useSaveDailyNote();
  const saved = notes?.find((n) => n.day === day)?.body ?? "";
  const [text, setText] = useState<string | null>(null);
  // The note as stored, until it is typed into here.
  useEffect(() => setText(null), [day]);
  const shown = text ?? saved;
  const dirty = text != null && text !== saved;
  return (
    <div className="space-y-1.5">
      <Textarea
        value={shown}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => dirty && save.mutate({ day, body: shown }, { onSuccess: () => setText(null) })}
        placeholder="Bias for the day, what would change it, and your limits. Saved when you click away."
        className="min-h-[7.5rem] resize-y text-sm"
        aria-label="Today's plan"
        data-testid="today-plan"
      />
      <p className="text-[11px] text-muted-foreground">{save.isPending ? "Saving…" : dirty ? "Not saved yet: click away to save." : saved ? "Saved in today's note." : notes ? "Nothing written for today yet." : ""}</p>
    </div>
  );
}

const ROUND_KEY = "edgeline.round.seen";
const STOPS = [
  { id: "money", name: "My money", href: "/portfolio", line: "Total value, wallets, Lulo" },
  { id: "vaults", name: "Vaults", href: "/portfolio/vaults", line: "Performance and risk" },
  { id: "following", name: "Following", href: "/portfolio/following", line: "Sigil Core and Astekz" },
];

/** The once-a-day pages, and whether each has been opened from here today. */
function Round({ day }: { day: string }) {
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      const v = JSON.parse(store.get(ROUND_KEY) ?? "null") as { day?: string; seen?: string[] } | null;
      return v?.day === day ? (v.seen ?? []) : [];
    } catch {
      return [];
    }
  });
  const mark = (id: string) => {
    const next = Array.from(new Set([...seen, id]));
    setSeen(next);
    store.set(ROUND_KEY, JSON.stringify({ day, seen: next }));
  };
  const moves = useQuery<{ events: MoveEvent[] }>({ queryKey: ["/api/followed/moves"], retry: false, staleTime: 10 * 60_000 });
  const cut = localDay(Date.now() - 2 * 86400_000);
  const fresh = (moves.data?.events ?? []).filter((e) => e.date >= cut).length;
  const left = STOPS.filter((s) => !seen.includes(s.id)).length;
  return (
    <Card className="space-y-2.5 border-card-border bg-card p-4" data-testid="today-round">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <H2>Daily round · once a day</H2>
        <span className={`text-[11px] ${left ? "text-amber-500" : "text-emerald-400"}`}>{left ? `${left} of ${STOPS.length} left today` : "Done for today"}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {STOPS.map((s) => {
          const done = seen.includes(s.id);
          return (
            <Link key={s.id} href={s.href} onClick={() => mark(s.id)} className="flex items-center gap-2 rounded-md border border-border/70 px-3 py-2.5 transition-colors hover:border-primary/40" data-testid={`today-round-${s.id}`}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{s.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{s.id === "following" && fresh > 0 ? `${fresh} position ${fresh === 1 ? "change" : "changes"} in the last 3 days` : s.line}</span>
              </span>
              <span className={`text-[11px] ${done ? "text-emerald-400" : "text-amber-500"}`}>{done ? "seen" : "to look"}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </Link>
          );
        })}
      </div>
    </Card>
  );
}

export default function TodayPage() {
  const session = useQuery<SessionResponse>({ queryKey: ["/api/session"] });
  const { data: trades, isLoading, isError } = useTrades();
  const anyOpen = (trades ?? []).some((t) => t.status === "open" && !t.contract?.trim());
  const { data: marks } = useMarks(anyOpen);
  const { data: tags } = useMistakeTags();
  const rails = useGuardRails();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const day = localDay(now);
  const b = useMemo(() => (trades ? todayBoard(trades, marks, new Date(now)) : null), [trades, marks, now]);
  const score = useMemo(() => (trades ? edgeScore(trades, { rails, tags: tags ?? [] }) : null), [trades, rails, tags]);
  const cal = useQuery<{ events: CalendarEvent[] }>({ queryKey: ["/api/calendar"], staleTime: 30 * 60_000 });
  const events = (cal.data?.events ?? []).filter((e) => localDay(new Date(e.at).getTime()) === day).sort((a, z) => a.at.localeCompare(z.at));
  const held = new Set((trades ?? []).filter((t) => t.status === "open").map((t) => t.symbol.toUpperCase()));

  return (
    <div className="space-y-4" data-testid="page-today">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-bold tracking-tight">Today</h1>
        <span className="text-xs text-muted-foreground">{new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</span>
      </div>

      {/* ---------------------------- open trades ---------------------------- */}
      <Card className="space-y-2.5 border-card-border bg-card p-4" data-testid="today-open">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <H2>Open trades and risk</H2>
          {b && b.open.length > 0 && (
            <span className="font-mono text-xs">
              open <span className={tone(b.openR)}>{b.openR == null ? "no live price" : fmtR(b.openR, 1)}</span> · booked <span className={tone(b.bookedR)}>{fmtR(b.bookedR, 1)}</span> · at risk <span className="text-amber-500">{risk(b.atRiskR)}</span>
              {b.unpriced > 0 && <span className="text-amber-500"> · {b.unpriced} with no stop</span>}
            </span>
          )}
        </div>
        {isLoading && <p className="py-3 text-xs text-muted-foreground">Reading the journal…</p>}
        {isError && !trades && <p className="py-3 text-xs text-amber-500">The journal could not be read just now.</p>}
        {b && b.open.length === 0 && (
          <p className="py-3 text-sm text-muted-foreground">
            Nothing open{b.pending ? `, ${b.pending} ${b.pending === 1 ? "order" : "orders"} waiting for a fill` : ""}.{" "}
            <Link href="/trade/new" className="text-sky-400 underline-offset-2 hover:underline">
              Log a trade
            </Link>
          </p>
        )}
        {b && b.open.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="py-1 pr-2 font-normal">Trade</th>
                  <th className="px-2 py-1 font-normal">Size left</th>
                  <th className="px-2 py-1 text-right font-normal">Booked</th>
                  <th className="px-2 py-1 text-right font-normal">Open</th>
                  <th className="px-2 py-1 text-right font-normal">To stop</th>
                  <th className="py-1 pl-2 text-right font-normal">To target</th>
                </tr>
              </thead>
              <tbody>
                {b.open.map((t) => (
                  <tr key={t.id} className="border-t border-border/50" data-testid={`today-open-${t.id}`}>
                    <td className="py-2 pr-2">
                      <Link href={`/trade/${t.id}`} className="font-semibold hover:text-sky-400">
                        {t.symbol}
                      </Link>{" "}
                      <span className="text-muted-foreground">{t.direction}</span>
                      {t.entryType && <span className="text-[11px] text-muted-foreground"> · {t.entryType}</span>}
                      {t.crossed && <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-500">through its {t.crossed}</span>}
                    </td>
                    <td className="px-2 py-2 font-mono text-xs">
                      <span className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-secondary align-middle">
                        <span className="block h-1.5 bg-sky-400" style={{ width: `${t.leftPct}%` }} />
                      </span>{" "}
                      {Math.round(t.leftPct)}%
                    </td>
                    <td className={`px-2 py-2 text-right font-mono text-xs ${tone(t.bookedR)}`}>{t.bookedR == null ? "—" : t.bookedR === 0 ? "0" : fmtR(t.bookedR, 1)}</td>
                    <td className={`px-2 py-2 text-right font-mono font-semibold ${tone(t.openR)}`}>{t.openR == null ? "—" : fmtR(t.openR, 1)}</td>
                    <td className={`px-2 py-2 text-right font-mono text-xs ${t.toStopR != null && t.toStopR < 0.25 ? "text-amber-500" : ""}`}>{t.toStopR == null ? "no stop" : fmtR(t.toStopR, 1)}</td>
                    <td className="py-2 pl-2 text-right font-mono text-xs">{t.toTargetR == null ? "—" : fmtR(t.toTargetR, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {b && b.open.length > 0 && b.pending > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {b.pending} {b.pending === 1 ? "order" : "orders"} waiting for a fill.
          </p>
        )}
      </Card>

      {/* --------------------------- plan and events -------------------------- */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="space-y-2.5 border-card-border bg-card p-4">
          <H2>Today's plan</H2>
          <Plan day={day} />
          {score?.weakest && score.weakest.score != null && score.weakest.score < 90 && (
            <p className="rounded-md bg-secondary/40 px-2.5 py-2 text-xs" data-testid="today-fix">
              <span className="font-semibold">The one thing to fix:</span> {score.weakest.label.toLowerCase()} ({score.weakest.score}/100). <span className="text-muted-foreground">{score.weakest.tip}</span>
            </p>
          )}
        </Card>
        <Card className="space-y-2 border-card-border bg-card p-4" data-testid="today-events">
          <H2>Events today</H2>
          {cal.isLoading && <p className="text-xs text-muted-foreground">Reading the calendar…</p>}
          {!cal.isLoading && events.length === 0 && <p className="text-sm text-muted-foreground">Nothing on the calendar today.</p>}
          <ul className="space-y-1.5">
            {events.map((e) => {
              const past = new Date(e.at).getTime() < now;
              const mine = e.kind === "earnings" && held.has(e.tag.toUpperCase());
              return (
                <li key={e.id} className={`flex items-baseline gap-2.5 text-sm ${past ? "opacity-50" : ""}`}>
                  <span className="w-11 shrink-0 font-mono text-xs text-muted-foreground">{hhmm(e.at)}</span>
                  <span className="min-w-0 flex-1 truncate">{e.title}</span>
                  <span className={`shrink-0 font-mono text-[11px] ${mine ? "text-amber-500" : e.impact === "high" ? "text-loss" : "text-muted-foreground"}`}>{mine ? "you hold it" : e.impact}</span>
                </li>
              );
            })}
          </ul>
          <Link href="/calendar" className="inline-block text-[11px] text-sky-400 underline-offset-2 hover:underline">
            The whole calendar
          </Link>
        </Card>
      </div>

      {/* ------------------------------ scorecard ----------------------------- */}
      {b && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" data-testid="today-score">
          <Tile label="Today" {...tally(b.today)} />
          <Tile label="This week" {...tally(b.week)} />
          <Tile label="This month" {...tally(b.month)} />
          <Tile label="Win rate" value={b.recent.winRate == null ? "—" : `${Math.round(b.recent.winRate * 100)}%`} sub={`last ${b.recent.trades} trades`} />
          <Tile label="Process" value={score?.score == null ? "—" : String(score.score)} sub={score?.score == null ? "not enough trades yet" : score.grade} />
        </div>
      )}

      {session.data?.admin && <Round day={day} />}

      {/* ----------------------------- last closed ---------------------------- */}
      {b && b.lastClosed.length > 0 && (
        <Card className="border-card-border bg-card p-4" data-testid="today-closed">
          <div className="flex items-baseline justify-between">
            <H2>Last closed</H2>
            <Link href="/journal" className="text-[11px] text-sky-400 underline-offset-2 hover:underline">
              Whole journal
            </Link>
          </div>
          <ul className="mt-1 divide-y divide-border/50">
            {b.lastClosed.map((c) => (
              <li key={c.id}>
                <Link href={`/trade/${c.id}`} className="flex items-baseline gap-3 py-2 text-sm hover:text-sky-400">
                  <span className="w-14 shrink-0 font-mono text-[11px] text-muted-foreground">{closedOn(c.exitTime, now)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold">{c.symbol}</span> <span className="text-muted-foreground">{c.direction}{c.entryType ? ` · ${c.entryType}` : ""}</span>
                  </span>
                  <span className={`font-mono font-semibold ${tone(c.r)}`}>{c.r == null ? "—" : fmtR(c.r, 1)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
