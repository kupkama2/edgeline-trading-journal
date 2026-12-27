import { EntryReason } from "./trade-evidence";
import { ManagementCard } from "./management-card";
import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useEffect, useState } from "react";
import { noteHash, parseNoteRead } from "@shared/note-read";
import { useLocation } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  EyeOff,
  Loader2,
  Skull,
  Sparkles,
  Star,
  ThumbsDown,
  Zap,
} from "lucide-react";
import { useMistakeTags, useTradeImages, useUpdateTrade, readTradeNote, noteOnLists } from "@/lib/data";
import { computeMetrics, fmtMoney, fmtR, EXIT_REASON_LABELS } from "@shared/metrics";
import { closeReadSummary } from "@shared/close-read";
import { exclusiveVerdict } from "@shared/well-traded";
import { isMiss, isReviewed } from "@shared/review";
import { StyleChip } from "@/components/style-switcher";
import { ResolveTradeDialog } from "@/components/resolve-trade";
import { useToast } from "@/hooks/use-toast";
import type { TradeWithTags } from "@shared/schema";
import { rewardToRisk } from "@shared/missed";
import { draftOf, draftSaved, dropDraft, keepDraft } from "@/lib/note-drafts";

const TradeChart = lazy(() =>
  import("@/components/trade-chart").then((m) => ({ default: m.TradeChart })),
);

/**
 * One trade, being judged after the fact.
 *
 * Shared by the day's review and the week's, because they are the same act at
 * two distances and having written it twice would mean fixing it twice. The
 * only thing that differs is how much is open when you arrive: a day is a
 * handful of trades and the charts may as well all be up, a week can be
 * twenty and having twenty charts fetch at once to scroll past is a page that
 * takes a second to become usable.
 *
 * What a review IS, here: a sentence about what you see now that you could not
 * see then, a verdict on how it was traded, and the chart to check the
 * sentence against. The note is the work — the rest is what makes the work
 * possible in under a minute a trade, which is the difference between a habit
 * and a thing you did twice.
 */
export function ReviewRow({
  trade: t,
  chartOpen = false,
  embedded = false,
}: {
  trade: TradeWithTags;
  /** Whether the chart starts up. A day says yes; a week says no. */
  chartOpen?: boolean;
  embedded?: boolean;
}) {
  const m = computeMetrics(t);
  const update = useUpdateTrade();
  const { data: demons = [] } = useMistakeTags();
  const { toast } = useToast();
  // The trade's one note (shared/notes.ts): the second look is added to it.
  const [note, setNote] = useState(() => draftOf(t.id, t.notes ?? "") ?? t.notes ?? "");
  /*
   * Whether the box holds something typed here and not yet saved. Until it
   * does, the box follows the trade: the day's debrief files a note onto
   * each trade, and so does the trade's own page, and a row still holding
   * the note it was opened with would send that stale one back with the
   * next verdict pressed and wipe the newer note out.
   */
  const [dirty, setDirty] = useState(() => draftOf(t.id, t.notes ?? "") !== undefined);
  useEffect(() => {
    // Exactly equal, not equal once trimmed: a space typed after a save is the start of the next word, not nothing.
    if (!dirty) setNote(t.notes ?? "");
    else if (note === (t.notes ?? "")) setDirty(false);
  }, [t.notes, dirty, note]);
  useEffect(() => {
    if (dirty) keepDraft(t.id, note, t.notes ?? "");
    else dropDraft(t.id);
  }, [t.id, t.notes, dirty, note]);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(chartOpen);
  const [resolving, setResolving] = useState(false);
  const [, navigate] = useLocation();

  const win = (m.actualPnL ?? 0) >= 0;
  const miss = isMiss(t);
  const { data: shots = [] } = useTradeImages(miss ? t.id : null);
  const shot = shots[0]?.data ?? null;
  const plannedR = miss && t.entryPrice > 0 ? rewardToRisk(t.entryPrice, t.initialStop, t.initialTarget) : null;

  /*
   * What has been pressed and not yet come back from the server.
   *
   * The buttons used to lock while any save on the row was on its way, so a
   * second press in that moment — "gone over", then "traded well" — fell on
   * a disabled button and was lost without a word. Now every press counts:
   * it shows at once from this, the saves go up one after another in the
   * order pressed (useUpdateTrade), and the entry is dropped when the trade
   * comes back saying the same.
   */
  const [ahead, setAhead] = useState<Partial<Pick<TradeWithTags, "wellTraded" | "tradedPoorly" | "tilt" | "reviewedAt">>>({});
  const [saving, setSaving] = useState(0);
  const now = { ...t, ...ahead };
  // A note alone counts as gone over; a press to take the stamp back has to be seen at once too.
  const done = "reviewedAt" in ahead ? Boolean(ahead.reviewedAt) : isReviewed(t);
  useEffect(() => {
    setAhead((a) => {
      const left = Object.fromEntries(Object.entries(a).filter(([k, v]) => (k === "reviewedAt" ? Boolean(v) !== Boolean(t.reviewedAt) : (t as any)[k] !== v)));
      return Object.keys(left).length === Object.keys(a).length ? a : left;
    });
  }, [t.wellTraded, t.tradedPoorly, t.tilt, t.reviewedAt]);

  /** Null when it did not save. */
  const write = (patch: Record<string, unknown>) => {
    setSaving((n) => n + 1);
    return update
      .mutateAsync({ id: t.id, trade: patch as any })
      .then((saved: any) => {
        if ("notes" in patch) {
          const kept = (saved?.notes ?? patch.notes ?? null) as string | null;
          noteOnLists(t.id, kept);
          draftSaved(t.id, String(patch.notes ?? ""), kept ?? "");
        }
        return { reading: saved?.noteReading === true };
      })
      .catch((err: any) => {
        // What was shown ahead of the save did not happen: back to what the trade says.
        setAhead({});
        toast({
          title: "That didn't save",
          description: String(err?.message ?? err).slice(0, 160),
          variant: "destructive",
        });
        return null;
      })
      .finally(() => setSaving((n) => n - 1));
  };

  /** The note as typed, when it differs from what is saved: every press on the row takes it along, so none of them can leave it behind. */
  const unsavedNote = () => (dirty && note.trim() !== (t.notes ?? "").trim() ? { notes: note.trim() || null } : {});

  /**
   * Traded well and tilt are one answer, not two checkboxes.
   *
   * exclusiveVerdict is what keeps them from both being true — a trade cannot
   * be your best execution of the month and a tilt trade at once, and the one
   * place that rule lives is shared so every writer obeys it. Pressing the one
   * already set clears it: the second press of a toggle is how somebody takes
   * back a judgement they made too fast.
   */
  const verdict = (field: "wellTraded" | "tradedPoorly" | "tilt") => {
    const on = now[field] === true;
    const patch = exclusiveVerdict({ [field]: !on } as any) as Record<string, boolean>;
    setAhead((a) => ({ ...a, ...patch }));
    void write({ ...patch, ...unsavedNote() });
  };

  /**
   * The note, read into the fields it is about.
   *
   * The same reader the close form uses, pointed at the second pass instead of
   * the first — "should have let it run, chased the entry again" names a demon
   * and grades an entry, and typing those into pickers afterwards is the part
   * that stops getting done in week three. It only ever ADDS: demons and
   * highlights are merged, and a grade already set by hand is left alone,
   * because the read is a suggestion made from one sentence and what you put
   * there deliberately outranks it.
   */
  async function readIt() {
    if (!t.notes?.trim() && !note.trim()) return;
    setReading(true);
    try {
      // The note as saved is what gets read, so an unsaved edit is saved first.
      if (note.trim() !== (t.notes ?? "").trim() && !(await write({ notes: note.trim() || null }))) return;
      const r = await readTradeNote(t.id);
      if (!r) {
        toast({ title: "Couldn't read that", description: "The note is saved either way." });
        return;
      }
      setRead(closeReadSummary(r, demons) || "nothing it could place");
    } finally {
      setReading(false);
    }
  }

  // When the background read lands, the line says what it made of the note.
  useEffect(() => {
    if (!read?.startsWith("reading")) return;
    const rec = parseNoteRead(t.noteRead);
    if (!rec || rec.hash !== noteHash(t.notes ?? "")) return;
    const s = rec.set;
    const said = closeReadSummary(
      {
        exitReason: s.exitReason ?? null,
        entryGrade: s.entryGrade ?? null,
        stopGrade: s.stopGrade ?? null,
        exitGrade: s.exitGrade ?? null,
        noManagementOutcome: s.noManagementOutcome ?? null,
        demonIds: s.demonIds,
        highlights: s.highlights ?? [],
        verdict: s.verdict ?? null,
      },
      demons,
    );
    setRead(said || "read — nothing new to place");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.noteRead]);

  /** The note is the work; the stamp only records that the work happened. */
  async function mark() {
    const changed = dirty && note.trim() !== "" && note.trim() !== (t.notes ?? "").trim();
    const reviewedAt = done ? null : new Date().toISOString();
    setAhead((a) => ({ ...a, reviewedAt }));
    // The note goes along only when it was typed here: an untouched box is not a reason to write over the trade's note.
    const saved = await write({ ...unsavedNote(), reviewedAt });
    // The server reads a closed trade's changed note on its own, and says when it is.
    if (changed && saved?.reading) setRead("reading the note — the grades follow in a moment");
  }

  const when = new Date(t.exitTime ?? t.entryTime).toLocaleDateString(undefined, {
    weekday: "short",
    hour: "2-digit", hourCycle: "h23",
    minute: "2-digit",
  });

  return (
    <Card
      className={embedded ? "border-0 bg-transparent p-0 shadow-none" : `border-card-border bg-card p-3.5 transition-colors ${
        done ? "border-gain/30" : ""
      }`}
      data-testid={`card-review-${t.id}`}
      data-reviewed={done ? "true" : "false"}
    >
      {!embedded && <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => navigate(`/trade/${t.id}`)}
          className="font-mono text-sm font-semibold hover:underline"
          data-testid={`button-open-${t.id}`}
        >
          <SymbolIcon symbol={t.symbol} size={14} />
          {t.symbol}
        </button>
        <StyleChip styleId={t.styleId} />
        {t.scalp && (
          <Badge variant="outline" className="border-amber-500/40 text-[11px] text-amber-400">
            <Zap className="mr-1 h-3 w-3" />
            scalp
          </Badge>
        )}
        {miss && (
          <Badge variant="outline" className="border-sky-500/40 text-[11px] text-sky-400">
            <EyeOff className="mr-1 h-3 w-3" />
            didn't take
          </Badge>
        )}
        {!t.scalp && !miss && t.exitReason && (
          <Badge variant="outline" className="text-[11px] capitalize">
            {EXIT_REASON_LABELS[t.exitReason]}
          </Badge>
        )}
        <span className="text-[11px] text-muted-foreground">{when}</span>

        <span className="ml-auto flex items-center gap-2 font-mono text-sm">
          {miss ? (
            <span className="text-[12px] text-muted-foreground" data-testid={`review-miss-r-${t.id}`}>
              {plannedR != null ? (
                <>
                  planned <span className="font-semibold text-sky-400">{plannedR.toFixed(2)}R</span>
                </>
              ) : (
                "no levels logged"
              )}
            </span>
          ) : (
            <>
              <span className={`font-bold ${win ? "text-gain" : "text-loss"}`}>
                {fmtR(m.actualR)}
              </span>
              <span className={win ? "text-gain/80" : "text-loss/80"}>
                {fmtMoney(m.actualPnL)}
              </span>
            </>
          )}
        </span>
      </div>}

      {/* A miss carries its screenshot; that IS the record for one. */}
      {shot && (
        <button
          type="button"
          onClick={() => navigate(`/trade/${t.id}`)}
          className="mt-2 block w-full overflow-hidden rounded-md border border-card-border"
          data-testid={`review-miss-shot-${t.id}`}
        >
          <img src={shot} alt="" className="max-h-52 w-full bg-secondary/20 object-contain" />
        </button>
      )}


      {/*
        The chart, with the plan still drawn on it.
        Judging an exit off a row of numbers is judging it off your memory of
        the chart; this is the chart. Entry, stop and target are on it, so
        "did it reach the target after I got out" is a thing you can see
        rather than a thing you have to remember.
      */}
      {!t.scalp && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowChart((v) => !v)}
            className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            aria-expanded={showChart}
            data-testid={`button-review-chart-${t.id}`}
          >
            {showChart ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            {showChart ? "Hide the chart" : "Show the chart"}
          </button>
          {showChart && (
            <div className="mt-2">
              <Suspense
                fallback={<div className="h-40 animate-pulse rounded-md bg-secondary/30" />}
              >
                <TradeChart trade={t} />
              </Suspense>
            </div>
          )}
        </div>
      )}

      {embedded && <div className="my-3 space-y-3">
        <ManagementCard trade={t} />
        <EntryReason trade={t} />
      </div>}

      {/* One verdict, in one press. These are the two things worth saying
          about execution that are not a sentence, and they are the two the
          rest of the journal counts. */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={now.wellTraded ? "default" : "outline"}
          className={`h-7 text-[12px] ${now.wellTraded ? "" : "text-muted-foreground"}`}
          onClick={() => verdict("wellTraded")}
          aria-pressed={Boolean(now.wellTraded)}
          data-testid={`button-review-well-${t.id}`}
        >
          <Star className={`mr-1 h-3 w-3 ${now.wellTraded ? "fill-current" : ""}`} />
          Traded well
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={`h-7 text-[12px] ${
            now.tradedPoorly ? "border-orange-500/60 bg-orange-500/10 text-orange-400" : "text-muted-foreground"
          }`}
          onClick={() => verdict("tradedPoorly")}
          aria-pressed={Boolean(now.tradedPoorly)}
          data-testid={`button-review-poorly-${t.id}`}
        >
          <ThumbsDown className={`mr-1 h-3 w-3 ${now.tradedPoorly ? "fill-current" : ""}`} />
          Traded poorly
        </Button>
        <Button
          type="button"
          size="sm"
          variant={now.tilt ? "destructive" : "outline"}
          className={`h-7 text-[12px] ${now.tilt ? "" : "text-muted-foreground"}`}
          onClick={() => verdict("tilt")}
          aria-pressed={Boolean(now.tilt)}
          data-testid={`button-review-tilt-${t.id}`}
        >
          <Skull className="mr-1 h-3 w-3" />
          Tilt
        </Button>
        {/* For the order that was logged as a trade and never became one.
            Kept out of P&L rather than deleted: an entry that never filled
            and would have paid is a real cost, and the only way that pattern
            is ever visible is keeping the record. */}
        {t.status !== "cancelled" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 text-[12px] text-muted-foreground"
            onClick={() => setResolving(true)}
            data-testid={`button-review-unfilled-${t.id}`}
          >
            <Ban className="mr-1 h-3 w-3" />
            Never filled
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 text-[12px] text-muted-foreground"
          disabled={reading || note.trim() === ""}
          onClick={() => void readIt()}
          title="Read the note into the demons, the grades and the exit reason"
          data-testid={`button-review-read-${t.id}`}
        >
          {reading ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <Sparkles className="mr-1 h-3 w-3" />
          )}
          Read the note
        </Button>
        {read && (
          <span className="text-[11px] text-muted-foreground" data-testid={`review-read-${t.id}`}>
            {read}
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <Textarea
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setDirty(true);
          }}
          onBlur={() => {
            // Left with nothing new in it: the box goes back to following the trade.
            if (note.trim() === (t.notes ?? "").trim()) setDirty(false);
          }}
          placeholder={
            miss
              ? "Was passing it right? What would have had to be different?"
              : "The trade's note — add what you see now that you could not see then."
          }
          className="min-h-[72px] flex-1 basis-64 text-xs"
          data-testid={`input-review-note-${t.id}`}
        />
        <Button
          type="button"
          size="sm"
          variant={done ? "outline" : "default"}
          className="h-9 shrink-0 text-[12px]"
          onClick={() => void mark()}
          data-testid={`button-review-${t.id}`}
        >
          {saving > 0 ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Check className="mr-1.5 h-3.5 w-3.5" />
          )}
          {done ? (now.reviewedAt ? "Gone over" : "Gone over · the note counts") : "Mark gone over"}
        </Button>
      </div>

      {resolving && <ResolveTradeDialog trade={t} onClose={() => setResolving(false)} />}
    </Card>
  );
}
