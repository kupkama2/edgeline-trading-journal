import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { gateAnswers, signalFrom, type GateQuestion, type GateRecord } from "@shared/gate";

/* Who the last few signals came from, kept in this browser so a name is typed once. */
const SOURCES_KEY = "edgeline.gate.signal-sources";
function recentSources(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SOURCES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x) => typeof x === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}
function rememberSource(name: string): void {
  try {
    const rest = recentSources().filter((x) => x.toLowerCase() !== name.toLowerCase());
    localStorage.setItem(SOURCES_KEY, JSON.stringify([name, ...rest].slice(0, 6)));
  } catch {
    /* nothing to remember with */
  }
}

/**
 * The pre-trade gate, as a card: one line a question, its answer beside it.
 * Every answer starts green; a tap on a line flips it red. One button puts
 * the answers on the record, red ones included: a trade taken against a
 * question is taken, and the record says so. Shared by the entry card, the
 * terminal (before Send) and the journal (after a tracked position appears).
 */
export function GateQuestions({
  questions,
  where,
  onDone,
  onSignal,
  title = "Pre-trade gate",
  testId = "gate",
  compact = false,
  focus = false,
}: {
  questions: GateQuestion[];
  where: GateRecord["where"];
  /** The answers, confirmed: all green, or with the red ones as flipped. */
  onDone: (record: GateRecord) => void;
  /**
   * Offered where a trade is being logged: it was someone else's call, so
   * the questions do not apply. A name, and the record says whose.
   */
  onSignal?: (record: GateRecord) => void;
  title?: string;
  testId?: string;
  /** Smaller heading: for a card on a page, not a gate in the way. */
  compact?: boolean;
  /** Put the keyboard on the confirm button, so Enter is the whole gate. */
  focus?: boolean;
}) {
  const [red, setRed] = useState<string[]>([]);
  const [signalOpen, setSignalOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [sources] = useState(recentSources);
  const flip = (id: string) => setRed((r) => (r.includes(id) ? r.filter((x) => x !== id) : [...r, id]));
  const at = () => new Date().toISOString();
  const sendSignal = (raw: string) => {
    const name = signalFrom(raw);
    if (!name || !onSignal) return;
    rememberSource(name);
    // A signal carries only what was flipped: the rest was never the trader's to answer.
    onSignal({ at: at(), answers: gateAnswers(questions, red, true), where, signal: { from: name } });
  };
  const reds = red.length;
  return (
    <div data-testid={testId}>
      <h3 className={compact ? "text-sm font-semibold tracking-tight" : "text-base font-semibold tracking-tight"}>{title}</h3>
      <div className={`mt-2 divide-y divide-border/60 overflow-hidden rounded-lg border ${reds ? "border-loss/60" : "border-border"}`}>
        {questions.map((q) => {
          const off = red.includes(q.id);
          const said = (q.good === "yes") !== off ? "Yes" : "No";
          return (
            <button
              key={q.id}
              type="button"
              onClick={() => flip(q.id)}
              aria-pressed={off}
              title={q.hint}
              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-secondary/40 ${off ? "bg-loss/10" : ""}`}
              data-testid={`${testId}-q-${q.id}`}
            >
              <span className="min-w-0 text-[13px] leading-snug">
                {q.text}
                {off && q.hint && <span className="block text-[11px] leading-snug text-muted-foreground">{q.hint}</span>}
              </span>
              <span className={`shrink-0 text-[12px] font-semibold ${off ? "text-loss" : "text-gain"}`}>{said}</span>
            </button>
          );
        })}
      </div>
      {signalOpen && onSignal && (
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            sendSignal(from);
          }}
          data-testid={`${testId}-signal`}
        >
          <div className="flex gap-1.5">
            <Input autoFocus value={from} onChange={(e) => setFrom(e.target.value)} maxLength={60} placeholder="Signal from" className="h-8 min-w-0 flex-1 text-xs" data-testid={`${testId}-signal-from`} />
            <Button type="submit" size="sm" className="h-8 px-3 text-[12px]" disabled={!signalFrom(from)} data-testid={`${testId}-signal-save`}>
              Continue
            </Button>
          </div>
          {sources.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {sources.map((name) => (
                <button key={name} type="button" onClick={() => sendSignal(name)} className="rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground/90 hover:border-primary/50" data-testid={`${testId}-signal-recent`}>
                  {name}
                </button>
              ))}
            </div>
          )}
        </form>
      )}
      <div className="mt-2 flex items-center gap-2">
        {onSignal && !signalOpen && (
          <button type="button" onClick={() => setSignalOpen(true)} className="text-[12px] text-primary hover:underline" data-testid={`${testId}-signal-open`}>
            From a signal
          </button>
        )}
        {!signalOpen && (
          <Button
            size="sm"
            autoFocus={focus}
            variant={reds ? "destructive" : "default"}
            className="ml-auto h-8 px-3 text-[12px]"
            onClick={() => onDone({ at: at(), answers: gateAnswers(questions, red), where })}
            data-testid={`${testId}-confirm`}
          >
            {reds ? `Continue with ${reds} red` : "All green"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The gate over something: the form stays underneath, blurred, until the answers are confirmed. */
export function GateOverlay(props: Parameters<typeof GateQuestions>[0]) {
  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center overflow-auto rounded-lg bg-background/85 p-3 backdrop-blur-sm" data-testid={`${props.testId ?? "gate"}-overlay`}>
      <Card className="w-full max-w-md border-card-border bg-card p-4 shadow-lg">
        <GateQuestions {...props} focus />
      </Card>
    </div>
  );
}

/*
 * A green gate for a symbol, remembered for ten minutes in this tab: the
 * terminal's Send asks once, not on every nudge of a resting limit.
 */
const PASS_MS = 10 * 60_000;
const passes = new Map<string, { at: number; record: GateRecord }>();
export function gatePassFor(key: string): GateRecord | null {
  const p = passes.get(key);
  if (!p || Date.now() - p.at > PASS_MS) return null;
  return p.record;
}
export function rememberGatePass(key: string, record: GateRecord): void {
  passes.set(key, { at: Date.now(), record });
}
