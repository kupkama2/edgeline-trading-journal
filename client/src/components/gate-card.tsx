import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { GateQuestions } from "@/components/gate";
import { usePrefs, useSetPrefs } from "@/lib/prefs";
import { useSetTradeGate } from "@/lib/data";
import { computeMetrics } from "@shared/metrics";
import { DEFAULT_GATE_QUESTIONS, gateReport, parseGate, redAnswers, type GateQuestion, type GateRecord, type GateSettings } from "@shared/gate";
import { parseTerminalRef } from "@shared/terminal";
import type { TradeWithTags } from "@shared/schema";
import { num } from "@/components/trade-shared";
import { agoLabel } from "@/lib/trade-draft";

/** The trade the gate is about, in one line: side, size, entry, stop, account, when. */
export function GateTradeLine({ trade, onOpen }: { trade: TradeWithTags; onOpen?: () => void }) {
  const long = trade.direction === "long";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid={`gate-trade-${trade.id}`}>
      <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold uppercase ${long ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"}`}>{trade.direction}</span>
      <span className="text-base font-bold tracking-tight">{trade.symbol}</span>
      <span className="font-mono text-xs text-foreground/90">
        {num(trade.size)} @ {num(trade.entryPrice)}
      </span>
      <span className="font-mono text-xs text-muted-foreground">
        stop {trade.initialStop != null ? <span className="text-red-400">{num(trade.initialStop)}</span> : <span className="text-amber-500">none</span>}
        {trade.initialTarget != null && (
          <>
            {" "}· target <span className="text-emerald-400">{num(trade.initialTarget)}</span>
          </>
        )}
      </span>
      <span className="text-[11px] text-muted-foreground">
        {trade.account} · {agoLabel(trade.entryTime)}
      </span>
      {onOpen && (
        <Button size="sm" variant="outline" className="ml-auto h-7 px-2.5 text-[11px]" onClick={onOpen} data-testid={`gate-open-${trade.id}`}>
          Open trade
        </Button>
      )}
    </div>
  );
}

/**
 * The gate as it was answered, on the trade: each question with its answer,
 * green or red, and when and where it was asked.
 */
export function GateRecordCard({ trade }: { trade: TradeWithTags }) {
  const prefs = usePrefs();
  const g = parseGate(trade.gate);
  if (!g) return null;
  const reds = redAnswers(prefs.gate.questions, g);
  const where = { "entry-card": "on the entry card", terminal: "in the terminal", tracked: "after the fact, on the journal" }[g.where];
  // Folded by default: the verdict is the line that matters; the answers are there on a click.
  return (
    <Card className={`border-card-border bg-card px-4 py-3 ${g.signal ? "border-sky-500/40" : reds.length ? "border-red-500/40" : "border-emerald-500/40"}`} data-testid="card-gate-record">
      <details>
        <summary className="flex cursor-pointer select-none flex-wrap items-baseline justify-between gap-2 [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-semibold tracking-tight">
            The gate <span className="ml-1 text-[11px] font-normal text-muted-foreground">{g.signal ? "marked" : "asked"} {where}, {new Date(g.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
          </span>
          <span className={`font-mono text-[10px] uppercase tracking-wider ${g.signal ? "text-sky-400" : reds.length ? "text-red-400" : "text-emerald-400"}`} data-testid="text-gate-verdict">
            {g.signal ? `signal · ${g.signal.from}${reds.length ? ` · ${reds.length} red` : ""}` : g.skipped ? "skipped · counts as red" : reds.length ? `${reds.length} red` : "green"}
          </span>
        </summary>
      {g.signal && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          Taken from a signal by {g.signal.from}. {Object.keys(g.answers).length ? "The questions were optional; these were marked:" : "No question was marked."}
        </p>
      )}
      {!g.skipped && (
        <ul className="mt-2 divide-y divide-border/50 text-[12px]">
          {prefs.gate.questions.filter((q) => !g.signal || g.answers[q.id] != null).map((q) => {
            const a = g.answers[q.id];
            const red = a != null && a !== q.good;
            return (
              <li key={q.id} className="flex items-baseline justify-between gap-3 py-1" data-testid={`gate-record-${q.id}`}>
                <span className="text-foreground/90">{q.text}</span>
                <span className={`font-mono text-[11px] font-semibold uppercase ${a == null ? "text-muted-foreground" : red ? "text-red-400" : "text-emerald-400"}`}>{a ?? "—"}</span>
              </li>
            );
          })}
        </ul>
      )}
      </details>
    </Card>
  );
}

/**
 * On the trade page: a tracked position still without its gate asks there
 * too, where the trade is in full view; once answered, the record shows.
 */
export function TradeGateCard({ trade }: { trade: TradeWithTags }) {
  const prefs = usePrefs();
  const update = useSetTradeGate();
  const { toast } = useToast();
  if (trade.gate) return <GateRecordCard trade={trade} />;
  const ref = parseTerminalRef(trade.terminal);
  if (!prefs.gate.tracked || !ref?.tracked || (trade.status !== "open" && trade.status !== "pending")) return null;
  const write = async (record: GateRecord) => {
    try {
      await update.mutateAsync({ id: trade.id, gate: record });
    } catch (err: any) {
      toast({ title: "Not saved", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" });
    }
  };
  return (
    <Card className="border-amber-500/50 bg-card p-3" data-testid="card-trade-gate">
      <GateQuestions
        questions={prefs.gate.questions}
        where="tracked"
        afterTheFact
        compact
        onDone={write}
        onSkip={write}
        onSignal={write}
        title="Pre-trade questions"
        blurb="Already on, so a red answer goes on the record, not in the way."
        testId="trade-gate-q"
      />
    </Card>
  );
}

/* ------------------------------ a tracked position, asked after the fact ------------------------------ */

const ASKED_KEY = "edgeline.gate.asked";
const RECENT_MS = 24 * 60 * 60_000;

/**
 * A position the tracker found has already been entered; the gate cannot
 * stand in its way, so it asks after the fact, the moment the trade shows
 * up: a card on the journal, and a notification for a tab in the
 * background. The answers go on the trade like any other gate's.
 */
export function TrackedGateBanner({ trades }: { trades: TradeWithTags[] }) {
  const prefs = usePrefs();
  const update = useSetTradeGate();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const open = useMemo(() => {
    if (!prefs.gate.tracked) return [];
    const since = Date.now() - RECENT_MS;
    return trades.filter((t) => {
      if (t.gate || (t.status !== "open" && t.status !== "pending")) return false;
      const ref = parseTerminalRef(t.terminal);
      return !!ref?.tracked && new Date(t.entryTime).getTime() > since;
    });
  }, [trades, prefs.gate.tracked]);
  const first = open[0] ?? null;

  // Said once per trade, in the browser's memory, so a reload does not say it again.
  useEffect(() => {
    if (!first) return;
    let asked: number[] = [];
    try {
      asked = JSON.parse(localStorage.getItem(ASKED_KEY) ?? "[]");
    } catch {
      /* ask again, then */
    }
    if (asked.includes(first.id)) return;
    try {
      localStorage.setItem(ASKED_KEY, JSON.stringify([...asked.slice(-50), first.id]));
    } catch {
      /* nothing to remember with */
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        new Notification(`New ${first.direction} in ${first.symbol}`, { body: "Answer the pre-trade gate.", tag: `gate-${first.id}` });
      } catch {
        /* a tab that may not */
      }
    }
  }, [first?.id]);

  if (!first) return null;
  const write = async (record: GateRecord) => {
    try {
      await update.mutateAsync({ id: first.id, gate: record });
      const reds = redAnswers(prefs.gate.questions, record);
      if (record.signal) return void toast({ title: `${first.symbol}: from a signal`, description: `Marked as ${record.signal.from}'s call${reds.length ? `, with ${reds.length} red ${reds.length === 1 ? "answer" : "answers"} noted` : ""}.` });
      toast({
        title: reds.length ? `${first.symbol}: entered with ${reds.length === 1 ? "a red answer" : "red answers"}` : `${first.symbol}: every answer green`,
        description: reds.length ? `${reds.length} red ${reds.length === 1 ? "answer" : "answers"} on the record.` : "Every answer green, on the record.",
        variant: reds.length ? "destructive" : undefined,
      });
    } catch (err: any) {
      toast({ title: "Not saved", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" });
    }
  };
  return (
    <Card className="border-amber-500/50 bg-card p-3" data-testid="tracked-gate">
      <p className="mb-1 text-[11px] text-amber-500">
        New position seen on the venue{open.length > 1 ? ` · ${open.length - 1} more waiting behind it` : ""}.
      </p>
      <div className="mb-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-1.5">
        <GateTradeLine trade={first} onOpen={() => navigate(`/trade/${first.id}`)} />
      </div>
      <GateQuestions
        key={first.id}
        questions={prefs.gate.questions}
        where="tracked"
        afterTheFact
        compact
        onDone={write}
        onSkip={write}
        onSignal={write}
        title="Pre-trade questions"
        blurb="Already on, so a red answer goes on the record, not in the way."
        testId="tracked-gate-q"
      />
    </Card>
  );
}

/* ------------------------------ the record, in stats ------------------------------ */

export function GateStatsCard({ trades }: { trades: TradeWithTags[] }) {
  const prefs = usePrefs();
  const report = useMemo(
    () => gateReport(prefs.gate.questions, trades.map((t) => ({ gate: t.gate, status: t.status, r: computeMetrics(t).actualR }))),
    [trades, prefs.gate.questions],
  );
  const fmtR = (r: number | null) => (r == null ? "—" : `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`);
  if (report.passed.n + report.failed.n + report.signals.n === 0) return null;
  return (
    <Card className="border-card-border bg-card p-4 sm:p-5" data-testid="card-gate-stats">
      <h2 className="text-sm font-semibold">The pre-trade gate</h2>
      <p className="mt-0.5 text-[11px] text-muted-foreground">Trades that went in green against trades that went in red. The number that changes behaviour is the question that goes red most.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div className="rounded-md bg-secondary/40 p-2.5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">All green</p>
          <p className="font-mono text-lg text-emerald-400" data-testid="text-gate-passed">{fmtR(report.passed.avgR)}</p>
          <p className="text-[10px] text-muted-foreground">{report.passed.n} {report.passed.n === 1 ? "trade" : "trades"} · average R</p>
        </div>
        <div className="rounded-md bg-secondary/40 p-2.5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">With a red answer</p>
          <p className="font-mono text-lg text-red-400" data-testid="text-gate-failed">{fmtR(report.failed.avgR)}</p>
          <p className="text-[10px] text-muted-foreground">{report.failed.n} {report.failed.n === 1 ? "trade" : "trades"} · average R</p>
        </div>
        <div className="rounded-md bg-secondary/40 p-2.5">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Never asked</p>
          <p className="font-mono text-lg text-muted-foreground">{report.unanswered}</p>
          <p className="text-[10px] text-muted-foreground">closed without a gate</p>
        </div>
      </div>
      {report.signals.n > 0 && (
        <div className="mt-3 rounded-md bg-secondary/40 p-2.5" data-testid="gate-signals">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">From a signal</p>
          <p className="font-mono text-lg text-sky-400" data-testid="text-gate-signals">{fmtR(report.signals.avgR)}</p>
          <p className="text-[10px] text-muted-foreground">{report.signals.n} {report.signals.n === 1 ? "trade" : "trades"} · average R{report.signals.measured < report.signals.n ? ` of the ${report.signals.measured} with a stop` : ""} · not counted as green or red</p>
          <ul className="mt-1.5 space-y-0.5 text-[11px]">
            {report.signals.from.slice(0, 6).map((x) => (
              <li key={x.name} className="flex items-baseline justify-between gap-3">
                <span className="truncate text-foreground/90">{x.name}</span>
                <span className="shrink-0 font-mono text-muted-foreground">{x.n}× · {fmtR(x.avgR)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.red.length > 0 && (
        <ul className="mt-3 space-y-1 text-[11px]" data-testid="list-gate-red">
          {report.red.slice(0, 4).map((r) => (
            <li key={r.id} className="flex items-baseline gap-2">
              <span className="font-mono text-red-400">{r.n}×</span>
              <span className="text-foreground/90">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------ the questions, in Settings ------------------------------ */

export function GateSettingsCard() {
  const prefs = usePrefs();
  const set = useSetPrefs();
  const { toast } = useToast();
  const [draft, setDraft] = useState<GateSettings | null>(null);
  const g = draft ?? prefs.gate;
  const edit = (next: Partial<GateSettings>) => setDraft({ ...g, ...next });
  const editQ = (i: number, next: Partial<GateQuestion>) => edit({ questions: g.questions.map((q, j) => (j === i ? { ...q, ...next } : q)) });
  const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `q${Date.now() % 10000}`;
  const save = async () => {
    if (!draft) return;
    const problem = draft.questions.some((q) => !q.text.trim()) ? "Every question needs its text." : draft.questions.length === 0 ? "Keep at least one question." : null;
    if (problem) return toast({ title: "Not saved", description: problem, variant: "destructive" });
    const ids = new Set<string>();
    const questions = draft.questions.map((q) => {
      let id = q.id || slug(q.text);
      while (ids.has(id)) id = `${id}-2`;
      ids.add(id);
      return { ...q, id, text: q.text.trim(), hint: q.hint?.trim() || undefined };
    });
    try {
      await set.mutateAsync({ gate: { ...draft, questions } });
      setDraft(null);
      toast({ title: "Gate saved", description: `${questions.length} questions · ${[draft.entryCard && "entry card", draft.terminal && "terminal", draft.tracked && "tracked positions"].filter(Boolean).join(", ") || "nowhere"}.` });
    } catch (err: any) {
      toast({ title: "Not saved", description: String(err?.message ?? err).replace(/^\d+:\s*/, "").slice(0, 200), variant: "destructive" });
    }
  };
  const Toggle = ({ k, label, says }: { k: "entryCard" | "terminal" | "tracked"; label: string; says: string }) => (
    <button
      type="button"
      onClick={() => edit({ [k]: !g[k] } as Partial<GateSettings>)}
      className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${g[k] ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500" : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"}`}
      title={says}
      data-testid={`button-gate-${k}`}
    >
      {label}
    </button>
  );
  return (
    <Card className="border-card-border bg-card p-4 sm:p-5" data-testid="card-gate">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Pre-trade gate</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">The questions before every entry. Any red answer, no trade. Where it stands:</p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Toggle k="entryCard" label="entry card — hard" says="The form stays shut until every answer is green." />
        <Toggle k="terminal" label="terminal Send" says="Send asks once per symbol; a green gate holds ten minutes." />
        <Toggle k="tracked" label="tracked positions" says="A position the tracker finds asks after the fact; red answers go on the record." />
      </div>
      <ol className="mt-3 space-y-2">
        {g.questions.map((q, i) => (
          <li key={i} className="rounded-md border border-border/60 p-2" data-testid={`gate-edit-${i}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-4 text-right font-mono text-[10px] text-muted-foreground">{i + 1}</span>
              <Input value={q.text} onChange={(e) => editQ(i, { text: e.target.value })} className="h-7 min-w-[12rem] flex-1 text-xs" data-testid={`input-gate-text-${i}`} />
              <span className="text-[10px] text-muted-foreground">green on</span>
              <button type="button" onClick={() => editQ(i, { good: q.good === "yes" ? "no" : "yes" })} className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${q.good === "yes" ? "border-emerald-500/50 text-emerald-400" : "border-red-500/50 text-red-400"}`} data-testid={`button-gate-good-${i}`}>
                {q.good === "yes" ? "Yes" : "No"}
              </button>
              <Button size="sm" variant="ghost" className="h-7 px-2 text-[10px] text-muted-foreground" onClick={() => edit({ questions: g.questions.filter((_, j) => j !== i) })} data-testid={`button-gate-remove-${i}`}>
                remove
              </Button>
            </div>
            <Input value={q.hint ?? ""} onChange={(e) => editQ(i, { hint: e.target.value })} placeholder="a line under it, if the right answer needs saying" className="mt-1 h-7 text-[11px]" data-testid={`input-gate-hint-${i}`} />
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => edit({ questions: [...g.questions, { id: "", text: "", good: "yes" }] })} data-testid="button-gate-add">
          + question
        </Button>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] text-muted-foreground" onClick={() => edit({ questions: DEFAULT_GATE_QUESTIONS })} data-testid="button-gate-defaults">
          the defaults
        </Button>
        {draft && (
          <span className="ml-auto flex gap-1">
            <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => setDraft(null)} data-testid="button-gate-cancel">
              Cancel
            </Button>
            <Button size="sm" className="h-7 px-3 text-[11px]" onClick={save} disabled={set.isPending} data-testid="button-gate-save">
              Save
            </Button>
          </span>
        )}
      </div>
    </Card>
  );
}

/** A trade's gate, read for a row or a page. */
export function gateOf(t: { gate?: string | null }): GateRecord | null {
  return parseGate(t.gate);
}
