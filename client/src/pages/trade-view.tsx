import { useLayout } from "@/lib/layout";
import { SymbolIcon } from "@/components/symbol-icon";
import { ConfirmButton } from "@/components/confirm-button";
import { OrderStoryList } from "@/components/order-story";
import { ErrorBoundary, QueryError } from "@/components/error-boundary";
import { said } from "@/lib/format";
import { fmtWindow } from "@/lib/format";
import { useAccountBalances } from "@/lib/data";
import { waitingForTrade } from "@/lib/trade-wait";
import { CheckPreview, type CheckPreviewData } from "@/components/check-preview";
import { NoteReadChips } from "@/components/note-read-chips";
import { MajorityOutButton } from "@/components/majority-out";
import { failed, reportFailure } from "@/lib/report";
import { equityAt, fmtPercent, riskPercent } from "@shared/equity";
/**
 * One trade, in full — the single place a trade is ever looked at.
 *
 * Every route into a trade (a bar on the excursion chart, a point on the
 * dashboard curve, a row in the journal or on a day) opens this same view, so
 * what you see never depends on how you arrived.
 *
 * It is an overlay rather than a screen of its own: the page you came from
 * stays mounted underneath with its scroll and filters intact, and clicking
 * outside — or Escape, or the X — drops you straight back into it. But it
 * still has a URL, so a trade can be linked, bookmarked and reloaded; see the
 * router note in App.tsx for how those two facts coexist.
 *
 * Everything reads from the live list by id, so an edit made in the dialog
 * above (or a fill removed below) is reflected the moment the mutation lands.
 */
import { useEffect, useMemo, useRef, useState, Suspense, lazy } from "react";
import { useLocation, useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ThumbsDown,
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  ClipboardList,
  Loader2,
  Minus,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Skull,
  Star,
  X,
  Zap,
} from "lucide-react";
import {
  useCheckTrade,
  useDeleteFill,
  useDeleteTrade,
  useMarks,
  useAllTrades,
  useUpdateTrade,
} from "@/lib/data";
import { parseExtraTargets, parsePlaybook } from "@shared/trade-helpers";
import type { TradeWithTags } from "@shared/schema";
import { computeMetrics, fmtAmount, fmtFees, fmtMoney, fmtR, EXIT_REASON_LABELS } from "@shared/metrics";
import { positionLedger } from "@shared/fills";
import { contextLine, levelName, parseEntryContext } from "@shared/entry-context";
import { markNote, standingOf } from "@shared/marks";
import type { LevelDraft } from "@/components/trade-chart";
import { parseHighlights } from "@shared/highlights";
import { aftermathPending, aftermathWindowMs, couldLearnMore, pathIncomplete } from "@shared/aftermath";
import {
  alreadyDismissed,
  MarketSuggestion,
  type FieldChange,
} from "@/components/market-suggestion";
import { overrodeThePlan } from "@shared/grades";
import { exposureOf, fmtExposure } from "@shared/symbols";
import { GradeBadges } from "@/components/grade-picker";
import { LEVEL, LevelLabel, LevelLadder, PathBands } from "@/components/levels";
import { CoachLinks } from "@/components/call-sheet/coach-links";
import { StyleChip } from "@/components/style-switcher";
import { TradeImageGallery } from "@/components/trade-images";
/*
 * The charting engine is a third of a megabyte and draws for crypto trades
 * only — a futures trade never shows it at all. Loading it with the app makes
 * every session pay for a picture some of them never see.
 */
const TradeChart = lazy(() =>
  import("@/components/trade-chart").then((m) => ({ default: m.TradeChart })),
);
import { useCloseCardPaste } from "@/lib/close-paste";
import { useToast } from "@/hooks/use-toast";
import { saysAnythingAboutClose } from "@shared/close-card";
import type { CloseCard } from "@shared/close-card";
import { RationaleTags, markWhen, num, parseTags } from "@/components/trade-shared";
import { TradeEditor } from "@/components/trade-dialogs";
import { PairPicker } from "@/components/pair-picker";
import { StopMover } from "@/components/stop-mover";
import { NewTradeCard } from "@/components/new-trade-card";
import { FillDialog } from "@/components/fill-dialog";
import { ResolveTradeDialog } from "@/components/resolve-trade";
import { maskIfQuote } from "@shared/redact";
import { PlanHitPrompt } from "@/components/plan-hit";
import { ExecutionRead } from "@/components/execution-read";
import { ManagementCard } from "@/components/management-card";
import { TradeSetCard } from "@/components/trade-set";
import { PairSection } from "@/components/pair-line";
import { TradeGateCard } from "@/components/gate-card";

/** A figure the page will let you correct without opening the editor. */
export interface Editable {
  /** The trade column this figure is showing. */
  field: string;
  /** What is stored, which is not always what is displayed — R is derived. */
  current: number | null;
  /** A column the trade cannot exist without; emptying it is not a correction. */
  required?: boolean;
  save: (v: number | null) => Promise<unknown>;
}

/**
 * What a finished inline edit means.
 *
 * Four different nothings, and telling them apart is the whole rule:
 *
 *   - a value that is not a number — a slip, put the old one back
 *   - an empty box you clicked away from — you looked and left, keep what
 *     was there. This is the common one, and treating it as "delete" wiped
 *     numbers people were only reading
 *   - an empty box you pressed Enter on — somebody saying "clear this", so
 *     clear it, unless the trade cannot exist without the column
 *   - the same value it already had — nothing to write
 *
 * Blur otherwise commits exactly as Enter does: abandoning a field by looking
 * at something else is the commonest way to finish an edit, and losing the
 * number to it is indistinguishable from the edit never having worked.
 */
export type EditOutcome = { save: false } | { save: true; value: number | null };

/** "2 hours", "3 days" — how long a trade's aftermath window runs. */

/** A finger has no double-click worth relying on: on a touch screen one tap opens an inline edit. */
const COARSE = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/**
 * What makes a figure or a note that edits in place reachable without a
 * mouse: it takes focus, Enter opens it as a double-click does, and on a
 * touch screen a single tap does.
 */
function editKeys(open: () => void) {
  return {
    tabIndex: 0,
    role: "button" as const,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      open();
    },
    onClick: COARSE ? open : undefined,
  };
}

export function readEdit(
  raw: string,
  via: "enter" | "blur",
  edit: { current: number | null; required?: boolean },
): EditOutcome {
  const text = raw.trim();
  if (text === "") {
    if (via === "blur" || edit.required) return { save: false };
    return edit.current == null ? { save: false } : { save: true, value: null };
  }
  const next = Number(text);
  if (!isFinite(next)) return { save: false };
  return next === edit.current ? { save: false } : { save: true, value: next };
}

/**
 * The written fields, under the same gesture as the figures.
 *
 * Numbers were the only thing a double-click could correct, which made the
 * rationale and the note the two things you had to open a form for — and they
 * are precisely the fields you come back to, because what you thought at the
 * time is the part you get more honest about afterwards.
 *
 * Three differences from Fig, all forced by text. Enter inserts a newline
 * rather than committing, so there is an explicit Save; blur does NOT commit,
 * because clicking away from a paragraph you are mid-sentence on is not the
 * same promise as clicking away from a number; and empty is a legitimate
 * value, so clearing one clears it.
 */
function Words({
  label,
  value,
  field,
  trade,
  placeholder,
  children,
}: {
  label: string;
  value: string | null;
  field: "rationale" | "notes";
  trade: TradeWithTags;
  placeholder: string;
  /** Anything that belongs under the text when it is not being edited. */
  children?: React.ReactNode;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const update = useUpdateTrade();
  const { toast } = useToast();

  async function commit() {
    if (typing == null) return;
    const next = typing.trim();
    const now = (value ?? "").trim();
    setTyping(null);
    if (next === now) return;
    setSaving(true);
    try {
      await update.mutateAsync({ id: trade.id, trade: { [field]: next || null } as any });
    } catch (err: any) {
      // Not saved: the words go back in the box, where they can be sent again.
      setTyping(next);
      toast({
        title: "That didn't save",
        description: said(err).slice(0, 160),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <p className="mb-1 text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      {typing != null ? (
        <div className="space-y-1.5">
          <textarea
            autoFocus
            rows={4}
            aria-label={label}
            value={typing}
            onChange={(e) => setTyping(e.target.value)}
            onKeyDown={(e) => {
              // Escape abandons; the overlay's own Escape handler already
              // stands down while a textarea has focus.
              if (e.key === "Escape") setTyping(null);
              e.stopPropagation();
            }}
            placeholder={placeholder}
            className="w-full resize-y rounded border border-primary/50 bg-transparent px-2 py-1.5 text-xs outline-none"
            data-testid={`inline-${field}`}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              className="h-8 px-3 text-[12px] sm:h-6 sm:px-2 sm:text-[11px]"
              onClick={() => void commit()}
              data-testid={`inline-save-${field}`}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-3 text-[12px] text-muted-foreground sm:h-6 sm:px-2 sm:text-[11px]"
              onClick={() => setTyping(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p
            className={`-mx-1 cursor-text whitespace-pre-wrap rounded px-1 text-xs decoration-dotted underline-offset-4 hover:bg-secondary/40 hover:underline ${
              value ? "" : "text-muted-foreground"
            } ${saving ? "opacity-50" : ""}`}
            title={COARSE ? "Tap to edit" : "Double-click to edit"}
            data-testid={`view-${field}`}
            onMouseDown={(e) => e.detail > 1 && e.preventDefault()}
            onDoubleClick={() => setTyping(value ?? "")}
            {...editKeys(() => setTyping(value ?? ""))}
          >
            {value || placeholder}
          </p>
          {children}
        </>
      )}
    </div>
  );
}

/**
 * Small labelled figure; the page is mostly these.
 *
 * Given an `edit`, a double-click turns it into the number behind it and
 * Enter puts it back. Correcting how far a trade ran without you is a
 * two-second thought, and routing it through the full editor — open, find the
 * field among thirty others, save, close — costs more attention than the
 * correction is worth, which is how records stay wrong.
 *
 * The RAW value is what gets edited, never the rendering. These figures mostly
 * show R, and R is derived from a price against the stop; letting someone type
 * "3.2R" into a box that writes a price would store 3.2 as the price and
 * destroy the trade.
 */
function Fig({
  label,
  value,
  hint,
  tone,
  testId,
  edit,
  icon,
  onPreview,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "good" | "bad";
  testId?: string;
  edit?: Editable;
  /** Draws the label in the level vocabulary the rest of the app uses. */
  icon?: keyof typeof LEVEL;
  /**
   * What is in the box right now, before anything is written.
   *
   * Called on each keystroke while the field is open, and with `undefined`
   * the moment it closes — meaning the trade speaks for this figure again.
   * The chart draws whatever it is handed, so a stop being typed moves on
   * screen while it is still being typed, which is when you want to see it.
   */
  onPreview?: (v: number | null | undefined) => void;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  /** Hand what was typed to readEdit, and write it if it says to. */
  async function commit(via: "enter" | "blur") {
    if (typing == null || !edit) return;
    const outcome = readEdit(typing, via, edit);
    setTyping(null);
    onPreview?.(undefined);
    if (!outcome.save) return;
    setSaving(true);
    try {
      await edit.save(outcome.value);
    } catch (err: any) {
      /*
       * Said out loud. Without this the field simply snapped back to its old
       * value and the trader was left to guess whether it had saved — which is
       * the worst of the three things that can happen to an edit.
       */
      toast({
        title: "That didn't save",
        description: String(err?.message ?? err).slice(0, 160),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      {icon ? (
        <LevelLabel kind={icon} text={label} />
      ) : (
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      )}
      {typing != null ? (
        <input
          autoFocus
          type="number"
          step="any"
          inputMode="decimal"
          aria-label={label}
          value={typing}
          onChange={(e) => {
            setTyping(e.target.value);
            const text = e.target.value.trim();
            onPreview?.(text === "" ? null : isFinite(Number(text)) ? Number(text) : undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commit("enter");
            // Escape gets out with the old value intact. Without it the only
            // way out of a mis-click is to save something.
            if (e.key === "Escape") {
              setTyping(null);
              onPreview?.(undefined);
            }
            // The overlay closes on Escape from anywhere; not while a field is
            // open, or leaving one would throw the trade away too.
            e.stopPropagation();
          }}
          onBlur={() => void commit("blur")}
          className="w-full rounded border border-primary/50 bg-transparent px-1 py-0.5 font-mono text-base outline-none sm:text-sm"
          data-testid={`inline-${edit?.field}`}
        />
      ) : (
        <p
          className={`font-mono text-sm ${
            tone === "good" ? "text-gain" : tone === "bad" ? "text-loss" : ""
          } ${
            edit
              ? // A dotted underline that firms up on hover: enough to say
                // "this one answers to a double-click" without turning a page
                // of figures into a page of form controls. The padding is not
                // decoration — an unlogged figure renders as a single em-dash,
                // and a one-character double-click target is one you miss.
                "-mx-1 cursor-text rounded px-1 decoration-dotted underline-offset-4 hover:bg-secondary/40 hover:underline"
              : ""
          } ${saving ? "opacity-50" : ""}`}
          data-testid={testId}
          title={edit ? (COARSE ? "Tap to edit" : "Double-click to edit") : undefined}
          /* The second mousedown of a double-click is what selects the word.
             Swallowing it means the value does not flash highlighted on its
             way to becoming an input — which read as the click having done
             nothing at all. */
          onMouseDown={edit ? (e) => e.detail > 1 && e.preventDefault() : undefined}
          onDoubleClick={
            edit ? () => setTyping(edit.current == null ? "" : String(edit.current)) : undefined
          }
          {...(edit ? editKeys(() => setTyping(edit.current == null ? "" : String(edit.current))) : {})}
        >
          {value}
        </p>
      )}
      {/*
        An empty figure you can fill in should say so. "no path logged" is a
        true statement that reads as a dead end — the one moment the hint is
        worth spending on the way to change it rather than on what it means.
      */}
      {edit && edit.current == null && typing == null ? (
        <p className="text-[12px] text-muted-foreground">{COARSE ? "tap to log it" : "double-click to log it"}</p>
      ) : (
        hint && <p className="text-[11px] text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/** More fills than this and the list starts folded; the ledger line still says what they add up to. */
const FOLD_FILLS_OVER = 4;

/** The trade on a phone: edge to edge and the screen's full height, clear of the status bar and the home indicator. */
const PHONE_SHEET =
  "max-sm:left-0 max-sm:top-0 max-sm:w-full max-sm:rounded-none max-sm:h-[100dvh] max-sm:max-h-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:border-0 max-sm:px-4 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))] max-sm:pt-[max(1.5rem,env(safe-area-inset-top))] max-sm:data-[state=open]:zoom-in-100 max-sm:data-[state=open]:slide-in-from-top-0 max-sm:data-[state=open]:slide-in-from-left-0";

export default function TradeView({ under = "/" }: { under?: string }) {
  const [isNew] = useRoute("/trade/new");
  const [, params] = useRoute("/trade/:id");
  /*
   * Editing has its own address rather than its own window.
   *
   * Same surface, one segment deeper — which makes the back button leave the
   * editor instead of the trade, lets "edit this trade" be a link the journal
   * rows can point at, and survives a refresh. A boolean in component state
   * could do none of those.
   */
  const [isEditRoute, editParams] = useRoute("/trade/:id/edit");
  const id = isNew ? NaN : Number(editParams?.id ?? params?.id);
  // A pair's other leg opens over the same list. Do not carry a pending delete,
  // edited value, screenshot or fill dialog across records. Keep view/edit on
  // the same key so an intentional handoff to the editor retains the paste.
  return <TradeSheet key={isNew ? "new" : id} id={id} under={under} isNew={isNew} editing={isEditRoute} />;
}

function TradeSheet({ id, under, isNew, editing }: {
  id: number;
  under: string;
  isNew: boolean;
  editing: boolean;
}) {
  const [, navigate] = useLocation();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  // Every chapter: a trade opened from the stats, or a link, may be from any.
  const { data: trades, isLoading, isError: listFailed, error: listError, refetch: refetchList } = useAllTrades();

  const setEditing = (on: boolean) => {
    if (active.current) navigate(on ? `/trade/${id}/edit` : `/trade/${id}`, { replace: true });
  };
  const [resolving, setResolving] = useState(false);
  const [filling, setFilling] = useState<"add" | "partial" | null>(null);

  // A paper trade — one the terminal sent to a testnet — is kept out of the
  // journal's list, so its own page asks for it by id.
  const listed = useMemo(() => (trades ?? []).find((t) => t.id === id) ?? null, [trades, id]);
  const single = useQuery<TradeWithTags>({
    queryKey: [`/api/trades/${id}`],
    enabled: Number.isFinite(id) && !isLoading && !listed,
    // A trade that is gone, or a server that is not answering, is not asked for again every five seconds for as long as the window is open.
    refetchInterval: (q) => (q.state.status === "error" ? false : 5_000),
    retry: false,
  });
  // "Gone" is the server saying 404. Anything else is a read that failed, and saying "deleted" for it is a lie.
  const loadFailed = !listed && !single.data && ((listFailed && !trades) || (single.isError && !/^404\b/.test(String((single.error as any)?.message ?? ""))));
  const trade = listed ?? single.data ?? null;

  /*
   * Ctrl-V while VIEWING a live trade means the same thing as while editing
   * it: here is how it ended. It opens the editor with the exit already
   * filled in rather than making you find the button first — whether you
   * clicked View or Edit should not change what a paste does.
   */
  const { toast } = useToast();
  const [pastedCard, setPastedCard] = useState<CloseCard | null>(null);
  const { busy: readingCard } = useCloseCardPaste({
    trade,
    // Any trade, closed ones included: the exit is most often corrected after
    // the fact, and a screenshot of the fills is how you find out you logged
    // one exit for five. What the picture turns out to be decides what
    // happens next, not the trade's state.
    enabled: !editing && !!trade,
    surface: "dialog",
    onCard: (c) => {
      // A chart is the other thing Ctrl-V means here, and the gallery's own
      // listener has already kept it. Dragging the editor open over an
      // attachment would make the commoner gesture the more annoying one.
      if (!saysAnythingAboutClose(c)) {
        if (trade?.status !== "closed") {
          toast({
            title: "No exit on that screenshot",
            description:
              "It was attached to the trade, but there was nothing in it to close with — a fills table or a position card is what this reads.",
          });
        }
        return;
      }
      setPastedCard(c);
      setEditing(true);
    },
    // Without this a failed read was silent, which is indistinguishable from
    // a paste that was never noticed — and that is exactly what it looked
    // like from the outside.
    onError: (message) =>
      toast({ title: "Couldn't read that screenshot", description: message, variant: "destructive" }),
  });

  // Dismissing REPLACES the trade URL with the page underneath, so the back
  // button doesn't bounce you straight back into the trade you just closed.
  const close = () => {
    if (active.current) navigate(under, { replace: true });
  };
  // While a write dialog is stacked on top, a click inside it counts as
  // "outside" the overlay; without this guard, editing would dismiss both.
  // Editing happens INSIDE this overlay now, so it is not an inner window:
  // counting it as one would make Escape refuse to close the trade while the
  // editor is showing, with nothing on top to close instead.
  const innerOpen = resolving || filling != null;

  /*
   * Escape is handled here rather than left to the dialog primitive. Landing
   * cold on a trade URL, the primitive's own Escape handling stayed inert for
   * the first few seconds — click-outside and the close button worked
   * throughout, but the key did nothing — and a dismissal that works only
   * sometimes is worse than one that never did.
   *
   * Two details make this deterministic. It listens in the CAPTURE phase, and
   * it is registered when the overlay mounts, which is before any stacked
   * dialog registers its own: same target, same phase, so this handler runs
   * first and still sees the world as it was when the key went down. And it
   * reads the guard from a ref, because a dialog closing flushes state
   * synchronously mid-dispatch — a value captured in a closure would already
   * be stale by the time a later listener ran.
   */
  const innerOpenRef = useRef(false);
  innerOpenRef.current = innerOpen;
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      // A stacked write dialog gets first refusal: Escape closes that and
      // leaves the trade open behind it.
      if (innerOpenRef.current) return;
      /*
       * And so does a field being typed in. This handler listens in the
       * CAPTURE phase, so it sees the key before the field does and
       * stopPropagation down there comes far too late — Escape out of a
       * half-typed correction used to throw the whole trade away with it.
       */
      const el = document.activeElement;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (el instanceof HTMLElement && el.isContentEditable) return;
      // A calendar, a dropdown or a menu floating over the form closes first.
      if (el?.closest("[data-radix-popper-content-wrapper]")) return;
      // Other dialogs (e.g. market preview) also open above this trade.
      const dialog = el?.closest('[role="dialog"],[role="alertdialog"]');
      if (dialog && !dialog.matches('[data-trade-sheet]')) return;
      closeRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <>
      {/* Written once, at a stable position in the tree. Declaring this shell
          inside a conditional (or as a nested component) would give React a
          new component identity on every render and remount the dialog —
          which silently costs it its focus trap and its Escape handler. */}
      <Dialog open onOpenChange={(o) => !o && close()}>
        <DialogContent
          /* Narrower while a form is open: four columns of prices at the
             reading width made every box twice the width of its number. */
          /* On a phone, the whole screen: a card a few pixels short of it only showed the page underneath at its edges. */
          className={`content-start ${isNew || editing ? "max-h-[90vh] max-w-3xl" : "max-h-[94dvh] max-w-6xl focus:outline-none"} ${editing ? "pb-0" : ""} ${PHONE_SHEET}`}
          onOpenAutoFocus={(e) => {
            // Reading a trade should not put Enter on a position or review action.
            if (isNew || editing || !(e.target instanceof HTMLElement)) return;
            e.preventDefault();
            e.target.focus({ preventScroll: true });
          }}
          onInteractOutside={(e) => innerOpen && e.preventDefault()}
          /* Always declined here; the listener below owns Escape. Sharing the
             key with the primitive lost a race: closing a stacked dialog
             flushes innerOpen to false synchronously, so by the time this
             guard ran it no longer knew a dialog had just been dismissed and
             the trade closed along with it. */
          onEscapeKeyDown={(e) => e.preventDefault()}
          aria-describedby={undefined}
          data-trade-sheet=""
          data-testid="overlay-trade"
        >
          <DialogTitle className="sr-only">
            {isNew ? "Log trade" : trade ? `${editing ? "Edit " : ""}${trade.symbol} ${trade.direction} trade` : "Trade"}
          </DialogTitle>

          {/* A read takes a few seconds against a vision model, and for those
              seconds an unacknowledged paste is indistinguishable from one
              that was never noticed. Saying so is most of the fix. */}
          {readingCard && (
            <div
              className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-[12px]"
              data-testid="text-reading-card"
            >
              <Loader2 className="h-3 w-3 animate-spin text-primary" />
              Reading your screenshot…
            </div>
          )}

          {/* Creating has an address too, so "log a trade" is a link rather
              than a state only the journal can reach. Same window as viewing
              and editing one. */}
          <ErrorBoundary resetKey={`${id}:${editing}`} what="This trade">
          {isNew ? (
            <NewTradeCard
              defaultExpanded
              onOrdersDetected={() => {}}
              onCreated={(newId) => navigate(`/trade/${newId}`, { replace: true })}
            />
          ) : waitingForTrade({ hasTrade: !!trade, listLoading: isLoading, listed: !!listed, singleLoading: single.isLoading }) ? (
            <div className="space-y-4">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : !trade && loadFailed ? (
            <div className="p-2">
              <QueryError
                what="This trade"
                error={single.error ?? listError}
                onRetry={() => {
                  void refetchList();
                  void single.refetch();
                }}
                testId="trade-load-error"
              />
            </div>
          ) : !trade ? (
            <div className="p-4 text-center">
              <p className="text-sm">That trade is gone.</p>
              <p className="mt-1 text-xs text-muted-foreground">
                It was deleted, or the link points at an id that never existed.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={close}
                data-testid="button-back-journal"
              >
                <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                Back
              </Button>
            </div>
          ) : (
            /* One surface, two states. Viewing and editing are the same
               window showing the same trade, which is the whole point:
               "close this trade" is just editing it and filling in the exit,
               so it lands here too rather than opening a third thing. */
            editing ? (
              <TradeEditor
                trade={trade}
                card={pastedCard}
                inset="dialog"
                onClose={() => {
                  setEditing(false);
                  setPastedCard(null);
                }}
              />
            ) : (
              <TradeBody
                trade={trade}
                onEdit={() => setEditing(true)}
                onResolve={() => setResolving(true)}
                onFill={setFilling}
                onDeleted={close}
              />
            )
          )}
          </ErrorBoundary>
        </DialogContent>
      </Dialog>

      {/* Stacked above the overlay, not inside it: each is its own root, so
          Escape closes the top one and the trade stays open behind it. */}
      <ResolveTradeDialog trade={resolving ? trade : null} onClose={() => setResolving(false)} />
      <FillDialog
        trade={filling ? trade : null}
        kind={filling ?? "partial"}
        onClose={() => setFilling(null)}
      />
    </>
  );
}

/** The trade itself. Split out so the overlay shell above never remounts. */
/**
 * One trade's contents, with no window around them.
 *
 * Exported because the overlay is no longer the only place a trade is shown:
 * the journal expands a row into this same body in place, the way the log card
 * expands. Same component either way — a trade that looked different depending
 * on how you opened it was the thing this file's header promised not to do.
 */
export function TradeBody({
  trade,
  onEdit,
  onResolve,
  onFill,
  onDeleted,
  onDismiss,
}: {
  trade: TradeWithTags;
  onEdit: () => void;
  onResolve: () => void;
  onFill: (kind: "add" | "partial") => void;
  onDeleted: () => void;
  /**
   * How to put the trade away, when nothing around it offers that.
   *
   * The overlay has its own close button in the corner, so it passes
   * nothing. Expanded inside the journal there is no corner — and the panel
   * used to carry a second bar of its own, which left the ticker on screen
   * three times over: once on the row, once on that bar, once here. Given
   * this, the header below becomes the sticky one and carries the way out.
   */
  onDismiss?: () => void;
}) {
  const chartFirst = useLayout().version === "v5" || trade.status === "open" || trade.status === "pending";
  const { toast } = useToast();
  const deleteFill = useDeleteFill();
  const deleteTrade = useDeleteTrade();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const m = computeMetrics(trade);
  /*
   * Where an open trade stands right now.
   *
   * The journal's rows have shown this since marks existed, and the one place
   * that did not was the page you open to LOOK at the trade — which read two
   * em-dashes and "still running" beside a chart drawn from the very prices
   * that would have answered it. The figures are not missing because they are
   * unknowable; they were simply never asked for here.
   *
   * Asked for only while something is open, and only for a trade without a
   * contract code, which is the same condition the journal uses.
   */
  const { data: marks, isError: marksFailed } = useMarks(trade.status === "open" && !trade.contract?.trim());
  const last = trade.status === "open" ? (marks?.[trade.id] ?? null) : null;
  const mark = last && marksFailed ? { ...last, stale: true } : last;
  const standing = mark ? standingOf(trade, mark.price) : null;
  const note = mark ? markNote(mark, markWhen(mark.at)) : null;
  const liveUp = (standing?.pnl ?? 0) >= 0;

  /** One line, always — the two-line wrap in a narrow column read as a bug. */
  const when = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit", hourCycle: "h23",
      minute: "2-digit",
    });
  const sizeText = `${maskIfQuote(trade.sizeUnit, num(trade.size))}${trade.sizeUnit === "quote" ? " USD" : ""}`;
  // For a contract quoted in dollars per coin or per ounce, what the position
  // actually holds is the more useful of the two.
  const sizeHint =
    fmtExposure(exposureOf(trade.symbol, trade.size, trade.pointValue)) ??
    (trade.pointValue !== 1 ? `$${trade.pointValue}/pt` : undefined);
  /** How long it was on, in the coarsest unit that still says something. */
  const held = (() => {
    if (!trade.exitTime) return null;
    const ms = new Date(trade.exitTime).getTime() - new Date(trade.entryTime).getTime();
    if (!(ms > 0)) return null;
    const mins = Math.round(ms / 60000);
    if (mins < 90) return `${mins}m`;
    const hours = mins / 60;
    return hours < 36 ? `${hours.toFixed(hours < 10 ? 1 : 0)}h` : `${Math.round(hours / 24)}d`;
  })();
  const led = positionLedger(trade);

  /*
   * Reported either way. "Nothing came back" is a real answer here — the
   * archive may still not have the day — and a button that silently did
   * nothing would be indistinguishable from one that was broken.
   */
  const [rechecking, setRechecking] = useState(false);
  // The balance logged for this account before the trade, so 1R can also be
  // read as the share of the account it was. Blank when no such balance
  // exists — a balance logged afterwards says nothing about what was at
  // risk then.
  const { data: balances = [] } = useAccountBalances();
  const equityThen = equityAt(balances, trade.account, trade.entryTime);
  const [suggestion, setSuggestion] = useState<FieldChange[] | null>(null);
  const updateTrade = useUpdateTrade();
  /*
   * Binds a figure to the column behind it. The RAW value, never the
   * rendering: these mostly show R, and R is a price measured against the
   * stop — writing "3.2" into the price column would not be a correction, it
   * would be a different trade.
   */
  /**
   * An R reading in this trade's own dollars.
   *
   * Exact, not an estimate: 1R on this trade cost a known amount, so "+2.4R"
   * IS "$480 at the high". Null when there is nothing to convert — the figure
   * then falls back to whatever it said before, rather than printing "$0" for
   * a path that was never logged.
   */
  const inDollars = (r: number | null | undefined) =>
    r != null && isFinite(r) && m.riskDollars > 0 ? `${fmtMoney(r * m.riskDollars)} of it` : null;

  /*
   * Levels being typed, before anything is written.
   *
   * A key is here only while its field is open, which is what lets the chart
   * tell "the box is empty" (draw no line) from "nobody is editing this one"
   * (draw the trade's). Dragging does not go through here: the chart moves its
   * own line under the pointer and the write lands on release, which keeps a
   * gesture from re-rendering this whole page at sixty frames a second.
   */
  const [preview, setPreview] = useState<LevelDraft>({});
  const previewing = (field: string) => (v: number | null | undefined) =>
    setPreview((p) => {
      const next = { ...p };
      if (v === undefined) delete (next as any)[field];
      else (next as any)[field] = v;
      return next;
    });

  const editable = (field: string, current: number | null, required = false): Editable => ({
    field,
    current,
    required,
    save: (v) => updateTrade.mutateAsync({ id: trade.id, trade: { [field]: v } as any }),
  });
  const checkTrade = useCheckTrade();
  const [confirmRemeasure, setConfirmRemeasure] = useState(false);
  /*
   * Asking the market never writes on its own. The check runs as a preview;
   * what it would change is shown field by field (CheckPreview) and written
   * only on Apply. "Re-measure" is the same ask, allowed to replace path
   * numbers already on the trade rather than only fill blanks.
   */
  const [marketPreview, setMarketPreview] = useState<CheckPreviewData | null>(null);
  const [afterPreview, setAfterPreview] = useState<FieldChange[] | null>(null);
  async function ask(remeasure: boolean) {
    setRechecking(true);
    try {
      const res: any = await checkTrade.mutateAsync({ id: trade.id, remeasure, preview: true });
      const plan = res?.plan?.tradeId === trade.id ? res.plan : null;
      const proposed = res?.proposed?.tradeId === trade.id ? res.proposed : null;
      // A hand-read extreme the market would extend is a separate decision,
      // offered after this one.
      const mine = (res?.suggestions ?? []).find((x: any) => x.tradeId === trade.id);
      const extend = mine?.changes?.length && !alreadyDismissed(trade.id, mine.changes) ? mine.changes : null;
      if (proposed?.changes?.length) {
        setAfterPreview(extend);
        setMarketPreview({ proposed, plan });
        return;
      }
      if (extend) {
        setSuggestion(extend);
        return;
      }
      const said = { target_first: "the target first", stop_first: "the stop first" } as const;
      toast(
        plan
          ? {
              title: "Nothing to change",
              description: `Left alone, the plan would have hit ${said[plan.verdict as keyof typeof said] ?? plan.verdict}${
                plan.recorded && plan.recorded !== plan.verdict ? ` — your record says otherwise and is kept, since you set it` : ""
              }. Everything else on the trade already matches the market.`,
            }
          : {
              title: res?.error ? "Couldn't reach the market" : "Nothing new yet",
              description:
                res?.error ??
                "The archive has not published far enough past this trade. It is worth asking again tomorrow.",
              ...(res?.error ? { variant: "destructive" as const } : {}),
            },
      );
    } catch (err: any) {
      toast({
        title: "Couldn't reach the market",
        description: String(err?.message ?? err).slice(0, 160),
        variant: "destructive",
      });
    } finally {
      setRechecking(false);
      setConfirmRemeasure(false);
    }
  }
  const remeasure = () => ask(true);
  const recheck = () => ask(false);
  const tps = [trade.initialTarget, ...parseExtraTargets(trade.extraTargets)].filter(
    (x): x is number => x != null,
  );
  const highlights = parseHighlights(trade.highlights);
  const overrode = overrodeThePlan(trade);
  const playbook = parsePlaybook(trade.playbook);
  const playbookRows: [string, string][] = playbook
    ? ([
        ["Setup", playbook.setupName],
        ["Stop logic", playbook.stopLogic],
        ["Target logic", playbook.targetLogic],
        ["Confidence", playbook.confidence ? `${playbook.confidence} / 5` : undefined],
        ["Stand aside if", playbook.standAside],
      ].filter(([, v]) => v && String(v).trim()) as [string, string][])
    : [];
  // By the money, as the journal's row is: a trade with no stop has no R, and a loss with no R used to pass for a win here and show green.
  const win = (m.actualPnL ?? m.actualR ?? 0) >= 0;
  const waiting = trade.status === "pending";
  const plannedRr = m.risk > 0 && trade.initialTarget != null
    ? Math.abs(trade.initialTarget - trade.entryPrice) / m.risk
    : null;

  const reviewFlags = (
    <div role="group" aria-label="Trade classification" className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:[&>button]:px-1.5 [@media(pointer:coarse)_and_(max-width:639px)]:[&>button>svg]:hidden">
      {/* The verdict on the entry, flippable here because this is where a
          trade gets looked at properly.  A word once there is a verdict, and always
          on a touch screen, which has no hover to say what an icon means. */}
      <button
        type="button"
        onClick={() => updateTrade.mutate({ id: trade.id, trade: { tilt: !trade.tilt } }, { onError: failed("Tilt") })}
        aria-pressed={trade.tilt}
        title={
          trade.tilt
            ? "In the tilt book — click to put it back in the plan"
            : "Mark as tilt: it should not have been taken"
        }
        className={`flex shrink-0 items-center gap-1 rounded-md border min-h-9 px-2 text-xs sm:min-h-8 transition-colors ${
          trade.tilt
            ? "border-primary/50 bg-primary/10 text-primary"
            : "border-border text-muted-foreground hover:border-primary/50 hover:text-primary"
        }`}
        aria-label="Tilt"
        data-testid="button-view-tilt"
      >
        <Skull className="h-3 w-3" />
        {(trade.tilt || COARSE) && "Tilt"}
      </button>
      {/* The other verdict, on the execution rather than the idea. */}
      {!trade.tilt && (
        <button
          type="button"
          onClick={() =>
            updateTrade.mutate({ id: trade.id, trade: { wellTraded: !trade.wellTraded } }, { onError: failed("Traded well") })
          }
          aria-pressed={trade.wellTraded === true}
          title={
            trade.wellTraded
              ? "Traded well — click to take it back"
              : "Mark as traded well: waited for it, sized it, left it alone. Whatever it paid."
          }
          className={`flex shrink-0 items-center gap-1 rounded-md border min-h-9 px-2 text-xs sm:min-h-8 transition-colors ${
            trade.wellTraded
              ? "border-amber-500/50 bg-amber-500/10 text-amber-400"
              : "border-border text-muted-foreground hover:border-amber-500/50 hover:text-amber-400"
          }`}
          aria-label="Traded well"
          data-testid="button-view-well"
        >
          <Star className={`h-3 w-3 ${trade.wellTraded ? "fill-current" : ""}`} />
          {(trade.wellTraded || COARSE) && "Traded well"}
        </button>
      )}
      <button
        type="button"
        onClick={() =>
          updateTrade.mutate({ id: trade.id, trade: { tradedPoorly: !trade.tradedPoorly } }, { onError: failed("Traded poorly") })
        }
        aria-pressed={trade.tradedPoorly === true}
        title={
          trade.tradedPoorly
            ? "Traded poorly — click to take it back"
            : "Mark as traded poorly: chased it, sized it wrong, managed it badly. Whatever it paid."
        }
        className={`flex shrink-0 items-center gap-1 rounded-md border min-h-9 px-2 text-xs sm:min-h-8 transition-colors ${
          trade.tradedPoorly
            ? "border-orange-500/50 bg-orange-500/10 text-orange-400"
            : "border-border text-muted-foreground hover:border-orange-500/50 hover:text-orange-400"
        }`}
        aria-label="Traded poorly"
        data-testid="button-view-poorly"
      >
        <ThumbsDown className={`h-3 w-3 ${trade.tradedPoorly ? "fill-current" : ""}`} />
        {(trade.tradedPoorly || COARSE) && "Traded poorly"}
      </button>
      {/*
        Scalp, after the fact.
        A scalp is a way of RECORDING a trade, not a kind of trade, so which
        one a row is was only ever decidable at the moment it was logged —
        and the one place it changed by itself was the promotion, which
        quietly takes the flag off a scalp the moment you give it a full set
        of prices. That is the right default and it is also why a trade you
        think of as a scalp can end up without the mark.

        Going the other way needs a result to go on, since a scalp's figures
        come from a typed number rather than from prices: the P&L and the
        risk the trade already computed are written into the row as it is
        marked. Nothing is lost — the prices stay — so unmarking puts the
        trade straight back to reading from them.
      */}
      {trade.status === "closed" && (
        <button
          type="button"
          onClick={() =>
            updateTrade.mutate({
              id: trade.id,
              trade: trade.scalp
                ? ({ scalp: false, netPnl: null, riskAmount: null } as any)
                : ({
                    scalp: true,
                    netPnl: m.actualPnL ?? 0,
                    riskAmount: m.riskDollars > 0 ? m.riskDollars : null,
                  } as any),
            }, { onError: failed("Scalp mark") })
          }
          aria-pressed={trade.scalp === true}
          title={
            trade.scalp
              ? "Logged as a scalp — click to read it from its prices instead"
              : "Treat this as a scalp: a result rather than a set of prices"
          }
          className={`flex shrink-0 items-center gap-1 rounded-md border min-h-9 px-2 text-xs sm:min-h-8 transition-colors ${
            trade.scalp
              ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
              : "border-border text-muted-foreground hover:border-amber-500/40 hover:text-amber-400"
          }`}
          aria-label="Scalp"
          data-testid="button-view-scalp"
        >
          <Zap className="h-3 w-3" />
          {(trade.scalp || COARSE) && "Scalp"}
        </button>
      )}
      {/*
        How it was entered. Filled in by the venue's fills or the terminal's
        order where there is one; a click cycles it (limit, market, unset)
        for a trade nothing could read it from, or to correct one.
      */}
      <button
        type="button"
        onClick={() => {
          const next = trade.entryType === "limit" ? "market" : trade.entryType === "market" ? null : "limit";
          updateTrade.mutate({ id: trade.id, trade: { entryType: next } as any }, { onError: failed("Entry type") });
        }}
        title={
          trade.entryType === "limit"
            ? "Entered with a limit that rested on the book. Click for market."
            : trade.entryType === "market"
              ? "Entered at market: took liquidity (a market order, a stop, or a limit through the book). Click to clear."
              : "How was it entered? Click to mark it a limit entry; again for market."
        }
        className={`flex shrink-0 items-center gap-1 rounded-md border min-h-9 px-2 text-xs sm:min-h-8 transition-colors ${
          trade.entryType === "limit"
            ? "border-sky-500/50 bg-sky-500/10 text-sky-400"
            : trade.entryType === "market"
              ? "border-violet-500/50 bg-violet-500/10 text-violet-400"
              : "border-dashed border-border text-muted-foreground hover:text-foreground"
        }`}
        data-testid="button-view-entry-type"
      >
        {trade.entryType === "limit" ? "Limit entry" : trade.entryType === "market" ? "Market entry" : "Entry type?"}
      </button>
    </div>
  );

  const chart = (
    <>
      <PairPicker trade={trade} />

      <Suspense fallback={null}>
        <TradeChart
          trade={trade}
          draft={preview}
          /*
           * Drag a level, and it is written when you let go.
           *
           * Only on release: every figure on this page is derived from these
           * four numbers, and writing on each pixel of the drag would be a
           * hundred saves for one decision. The line follows the pointer
           * regardless — the chart moves it locally — so the gesture looks
           * live while only its outcome is recorded.
           */
          onLevel={(field, price, done) => {
            // A closed trade is a record: its lines are corrected in the
            // editor, never by a drag here (chart-levels.ts).
            if (!done || trade.status === "closed") return;
            updateTrade
              .mutateAsync({ id: trade.id, trade: { [field]: price } as any })
              .catch((err: any) =>
                /* Said out loud, for the same reason an inline edit says it:
                   the line springs back on the next read and a silent snap is
                   indistinguishable from the drag never having worked. */
                toast({
                  title: "That didn't save",
                  description: String(err?.message ?? err).slice(0, 160),
                  variant: "destructive",
                }),
              );
          }}
        />
      </Suspense>
      <ExecutionRead trade={trade}/>
    </>
  );

  return (
    <div className="min-w-0 space-y-3" data-testid={`page-trade-${trade.id}`}>
      {/* ------------------------------ header ------------------------------ */}
      {/*
        One header, and where there is no window around it, the one that
        sticks. A trade is a long panel: the identity and the actions are
        wanted at the bottom of it as much as the top, and a second bar
        stacked above this one only repeated the ticker.
      */}
      <div
        className={`flex min-w-0 flex-wrap items-center gap-2 ${
          onDismiss
            ? "sticky top-14 z-20 -mx-3 -mt-3 border-b border-border bg-card px-3 py-2 sm:-mx-4 sm:-mt-4 sm:px-4"
            : "sm:pr-8"
        }`}
        data-testid={`trade-header-${trade.id}`}
      >
        <div className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 sm:basis-52 ${!onDismiss && trade.status === "open" ? "max-sm:pr-8" : ""}`}>
          <h1 className="min-w-0 font-display text-xl sm:text-2xl font-semibold leading-tight [overflow-wrap:anywhere]"><SymbolIcon symbol={trade.symbol} size={20} />{trade.symbol}</h1>
          <span
            className={`flex shrink-0 items-center gap-0.5 text-[11px] font-semibold uppercase ${
              trade.direction === "long"
                ? "text-gain"
                : "text-loss"
            }`}
          >
            {trade.direction === "long" ? (
              <ArrowUpRight className="h-4 w-4" />
            ) : (
              <ArrowDownRight className="h-4 w-4" />
            )}
            {trade.direction}
          </span>
          <span className="border-l border-border pl-2 text-xs font-medium capitalize text-muted-foreground">
            {trade.status}
          </span>
          {trade.account && (
            <span className="max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">{trade.account}</span>
          )}
          <StyleChip styleId={trade.styleId} />
          <CoachLinks journalIds={[trade.id]}/>
        </div>
        {trade.status !== "open" && (
          <Button
            variant="outline"
            size="sm"
            className={`h-9 gap-1 px-2 text-xs sm:h-8 ${onDismiss ? "" : "max-sm:mr-9"}`}
            onClick={onEdit}
            data-testid="button-view-edit"
          >
            <Pencil className="mr-1 h-3 w-3" /> Edit
          </Button>
        )}
        {/* The way out, last in the cluster, where a close button goes. */}
        {onDismiss && (
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 text-muted-foreground hover:text-foreground sm:order-last"
            onClick={onDismiss}
            aria-label="Collapse trade details"
            title="Collapse trade details"
            data-testid={`button-dismiss-${trade.id}`}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
        {trade.status === "open" && (
          <div role="group" aria-label="Manage position" className="flex w-full flex-wrap gap-1.5 max-sm:[&>button]:h-9 max-sm:[&>button]:grow max-sm:[&>button]:px-1.5 max-sm:[&>button>svg]:hidden sm:w-auto">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-[12px]"
              title="Take profit or record a partial fill"
              onClick={() => onFill("partial")}
              data-testid="button-view-partial"
            >
              <Minus className="mr-1 h-3 w-3" /> Take
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-[12px]"
              onClick={() => onFill("add")}
              data-testid="button-view-add"
            >
              <Plus className="mr-1 h-3 w-3" /> Add
            </Button>
            <MajorityOutButton trade={trade} />
            <Button
              size="sm"
              className="h-8 text-[12px]"
              onClick={onEdit}
              data-testid="button-view-close"
            >
              Close or edit
            </Button>
          </div>
        )}
      </div>
      <PlacedOn raw={trade.entryContext} />
      {trade.status === "closed" && reviewFlags}

      {chartFirst && chart}
      {/* ------------------------------ result ------------------------------ */}
      <Card className="border-card-border bg-card p-3 sm:p-4">
        {/* Wrap on the width of the sheet itself, including an inline trade. */}
        <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-border/60 pb-3 [overflow-wrap:anywhere]">
        {!waiting && (
        <div className="flex min-w-0 grow basis-72 flex-wrap items-start gap-x-6 gap-y-2">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{trade.status === "closed" ? "Result" : "Current R"}</p>
            <p
              className={`font-mono text-3xl font-semibold leading-none ${
                trade.status === "closed"
                  ? win
                    ? "text-gain"
                    : "text-loss"
                  : standing?.currentR != null
                    ? liveUp
                      ? "text-gain"
                      : "text-loss"
                    : ""
              }`}
              data-testid="view-actual-r"
            >
              {trade.status === "closed"
                ? fmtR(m.actualR)
                : standing?.currentR != null
                  ? fmtR(standing.currentR)
                  : "—"}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground" title={note?.title}>
              {/* A scalp was never asked how it ended, so "Other" here is an
                  answer nobody gave. */}
              {trade.scalp
                ? "scalp"
                : trade.status === "closed"
                  ? EXIT_REASON_LABELS[trade.exitReason ?? "other"]
                  : mark && note
                    ? /* Priced, because an open trade's figures are a snapshot
                         rather than a result — and said to be live only when
                         they are. A perp read off spot, or off the archive,
                         carries the word for it instead. */
                      [note.badge ?? "open", num(mark.price), mark.stale ? markWhen(mark.at) : null].filter(Boolean).join(" · ")
                    : "Price unavailable"}
            </p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {m.fees > 0 || m.funding !== 0 ? "Net P&L" : "P&L"}
            </p>
            <p
              className={`font-mono text-xl font-semibold leading-none ${
                trade.status === "closed"
                  ? win
                    ? "text-gain"
                    : "text-loss"
                  : standing?.pnl != null
                    ? liveUp
                      ? "text-gain"
                      : "text-loss"
                    : ""
              }`}
              data-testid="view-pnl"
            >
              {trade.status === "closed"
                ? fmtMoney(m.actualPnL)
                : standing?.pnl != null
                  ? fmtMoney(standing.pnl)
                  : "—"}
            </p>
            {(m.fees > 0 || m.funding !== 0) && (
              <p className="mt-1 text-[11px] text-muted-foreground" data-testid="view-pnl-breakdown">
                {fmtMoney(m.grossPnL)} gross
                {m.fees > 0 && <> − {fmtFees(m.fees)} fees</>}
                {/* Funding is signed as received, so a positive figure is money
                    the position was paid to hold. Estimated from the venue's
                    rate history on the opening notional, and said to be. */}
                {m.funding !== 0 && (
                  <span
                    title="Estimated from the venue's funding-rate history over the hold, on the opening notional."
                    data-testid="view-funding"
                  >
                    {" "}
                    {m.funding > 0 ? "+" : "−"} {fmtFees(m.funding)} funding (est.)
                  </span>
                )}
              </p>
            )}
          </div>
        </div>
        )}

        {!trade.scalp && (
          <section aria-label="Trade levels" className="min-w-0 grow-[2] basis-[34rem]">
            <div className="trade-levels grid grid-cols-2 gap-3 text-sm sm:grid-cols-4" data-testid="journal-levels">
              <Fig
                label={waiting ? "Order" : "Entry"}
                icon="entry"
                value={num(trade.entryPrice)}
                testId="view-entry"
                edit={editable("entryPrice", trade.entryPrice, true)}
                onPreview={previewing("entryPrice")}
              />
              <Fig
                label="Initial stop"
                icon="stop"
                value={<span className="text-loss">{num(trade.initialStop)}</span>}
                testId="view-stop"
                edit={editable("initialStop", trade.initialStop, true)}
                onPreview={previewing("initialStop")}
              />
              <Fig
                label={tps.length > 1 ? "Targets" : "Target"}
                icon="target"
                value={
                  <span className="text-gain" data-testid="view-targets">
                    {tps.map((x) => num(x)).join(" → ") || "—"}
                    {trade.targetSource === "default" && (
                      <span
                        className="ml-1 text-[11px] text-muted-foreground"
                        title="No target was set, so it is 1R. It follows the stop until you type one."
                      >
                        1R default
                      </span>
                    )}
                  </span>
                }
                /* Only when there is one. With several the figure is a JOINED
                   list, and a box that shows "120 → 140" but writes a single
                   price would silently drop the rest of the plan. Those go
                   through the editor, which has a field per target. */
                edit={tps.length > 1 ? undefined : editable("initialTarget", trade.initialTarget)}
                onPreview={tps.length > 1 ? undefined : previewing("initialTarget")}
              />
              {trade.exitPrice != null ? (
                <Fig
                  label="Exit"
                  icon="exit"
                  value={<span className="text-sky-400">{num(trade.exitPrice)}</span>}
                  testId="view-exit"
                  edit={editable("exitPrice", trade.exitPrice)}
                  onPreview={previewing("exitPrice")}
                />
              ) : (
                <Fig
                  label="Size"
                  value={sizeText}
                  hint={sizeHint}
                  testId="view-size"
                  edit={editable("size", trade.size, true)}
                />
              )}
            </div>

            <LevelLadder
              bare
              className="mt-3"
              direction={trade.direction}
              entry={trade.entryPrice}
              stop={trade.initialStop}
              target={trade.initialTarget}
              extraTps={tps.slice(1)}
              exit={trade.exitPrice}
            />
          </section>
        )}
        </div>
        <div className="grid grid-cols-2 gap-3 [overflow-wrap:anywhere] sm:grid-cols-[repeat(auto-fit,minmax(8rem,1fr))]">
          {trade.scalp ? (
            /* A scalp's figures are the two it actually has. The price-based
               pair below edits mfe and mae, which a trade with no entry
               price cannot use — typing into them wrote a number nothing
               would ever read. */
            <>
              <Fig
                label="1R"
                value={m.riskDollars > 0 ? fmtAmount(m.riskDollars, 0) : "—"}
                hint={m.riskDollars > 0 ? "risked" : "no risk recorded"}
              />
              <Fig
                label="Best while in ($)"
                value={m.mfeR != null ? fmtR(m.mfeR) : "—"}
                hint={trade.netMfe != null ? fmtMoney(trade.netMfe) : "double-click to log it"}
                edit={editable("netMfe", trade.netMfe)}
                testId="view-mfe"
              />
              <Fig
                label="Worst while in ($)"
                value={m.maeR != null ? fmtR(m.maeR) : "—"}
                hint={trade.netMae != null ? fmtMoney(trade.netMae) : "double-click to log it"}
                edit={editable("netMae", trade.netMae)}
                testId="view-mae"
              />
            </>
          ) : (
          <>
          <Fig
            label={waiting ? "Risk if filled" : "1R"}
            value={m.risk > 0 ? fmtAmount(m.riskDollars, 0) : "—"}
            hint={
              trade.initialStop == null ? "No stop recorded" :
              m.risk === 0 ? "Stop at entry" :
              riskPercent(m.riskDollars, equityThen) != null
                ? `${num(m.risk)} pts · ${fmtPercent(riskPercent(m.riskDollars, equityThen))} of equity`
                : `${num(m.risk)} pts`
            }
          />
          <Fig
            label="Planned R:R"
            value={plannedRr != null ? num(plannedRr, 1) : "—"}
            hint={tps.length > 1 ? `${tps.length} targets` : undefined}
          />
          {!waiting && <>
          <Fig
            label="Best while in"
            value={m.mfeR != null ? fmtR(m.mfeR) : "—"}
            /*
             * Both units, rather than the page-wide R/USD switch the stats
             * carry. On ONE trade the switch would be a downgrade: R is the
             * better unit here because it is measured against this trade's own
             * plan, and hiding it to show dollars would lose the comparison the
             * figure exists for. Showing the money underneath costs a line and
             * loses nothing — it is the same question ("how much was I up at
             * the high?") answered permanently.
             *
             * What share you kept only means something once you are out. On a
             * running trade there is no exit to have kept anything of — and
             * falling back to "no path logged" was a flat contradiction of the
             * figure right above it.
             */
            hint={inDollars(m.mfeR) ?? (
              m.captureRatio != null
                ? `kept ${Math.round(m.captureRatio * 100)}%`
                : trade.status === "closed"
                  ? "no path logged"
                  : "high so far"
            )}
            edit={editable("mfe", trade.mfe)}
            testId="view-mfe"
          />
          <Fig
            label="Worst while in"
            value={m.maeR != null ? fmtR(m.maeR) : "—"}
            hint={
              inDollars(m.maeR) ?? (trade.status === "closed" ? "heat taken" : "heat so far")
            }
            edit={editable("mae", trade.mae)}
            testId="view-mae"
          />
          {/* The counterfactual leg: what the move did after you left. This is
              the number that says "if I had not closed it, it reached X" —
              distinct from Best reach, which is only what you were IN for. */}
          {m.leftBehindR != null && (
            <Fig
              label="After exit"
              value={fmtR(m.leftBehindR)}
              hint={
                inDollars(m.leftBehindR) ??
                (m.leftBehindR >= 0.5 ? "ran on without you" : "died on cue")
              }
              testId="view-left-behind"
              edit={editable("postExitPeak", trade.postExitPeak)}
            />
          )}
          </>}
          </>
          )}
        </div>

        {/* How you graded it, and — where the log allows — whether the grade
            agrees with the arithmetic. The delta only exists when the trade
            records what the untouched plan would have done, so its absence is
            stated rather than papered over with an assumption. */}
        {/* A scalp has no plan to have departed from, so "your call, not the
            plan's" is a verdict on a decision it never recorded. */}
        {trade.status === "closed" &&
          !trade.scalp &&
          (trade.entryGrade || trade.stopGrade || trade.exitGrade || overrode) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 pt-3">
              <GradeBadges
                entry={trade.entryGrade}
                stop={trade.stopGrade}
                exit={trade.exitGrade}
              />
              {overrode && (
                <span
                  className="font-mono text-[12px] text-muted-foreground"
                  data-testid="view-override-delta"
                >
                  {m.managementDeltaR != null ? (
                    <>
                      vs original plan{" "}
                      <span
                        className={
                          m.managementDeltaR >= 0 ? "text-gain" : "text-loss"
                        }
                      >
                        {fmtR(m.managementDeltaR)}
                        {m.managementDeltaDollars != null && ` (${fmtMoney(m.managementDeltaDollars)})`}
                      </span>
                    </>
                  ) : (
                    "Original outcome not logged"
                  )}
                </span>
              )}
            </div>
          )}
      </Card>

      {/* A pair's leg: the pair it is part of, with every leg. */}
      {trade.pairId && <PairSection trade={trade} />}

      {/* ------------------------------ the path ---------------------------- */}
      {/* Renders nothing at all for a futures trade or an unmatched ticker —
          a trade is not broken for having no Binance chart, and an apology
          in its place would be noise on every NQ row. */}
      {/*
        The errand the trader can see but the schedule cannot.

        The archive publishes a day at a time, so a trade closed yesterday has
        no file covering its own exit and its MAE and MFE are withheld rather
        than measured over half a window. Today the file is there — and nothing
        on screen changes to say so. The sweep would get to it eventually, on
        its own hourly throttle and per-run cap, which is fine for a background
        errand and no use at all to somebody looking straight at the gap.

        Offered only when there is something to gain: a closed trade, missing
        numbers, and recent enough that the archive could still be publishing
        data about it.
      */}
      {couldLearnMore(trade) && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-[12px]"
          data-testid="panel-recheck"
        >
          <span className="text-muted-foreground">
            {pathIncomplete(trade)
              ? trade.mae == null && trade.mfe == null
                ? "No price path on this one yet — the archive publishes a day at a time."
                : "The price path is only half filled in."
              : "The archive publishes a day at a time, so it may know more about this one than it did."}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto h-7 gap-1.5 px-2 text-[12px]"
            disabled={rechecking}
            onClick={recheck}
            data-testid="button-recheck-trade"
          >
            {rechecking ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3 text-gain" />
            )}
            Ask the market again
          </Button>
        </div>
      )}

      {/* Path numbers written before the edges of the hold were read at one
          minute — or typed by hand — can be re-measured on request. Two
          clicks, because it replaces numbers rather than filling blanks. */}
      {trade.status === "closed" &&
        !trade.scalp &&
        !trade.pathMeasuredAt &&
        [trade.mae, trade.mfe, trade.postExitPeak, trade.postExitAdverse].some((v) => v != null) && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-[12px]"
            data-testid="panel-remeasure"
          >
            <span className="text-muted-foreground">
              {confirmRemeasure
                ? "Reads MAE, MFE and the aftermath again, allowed to replace what is there — you see every change before it is written."
                : "These excursions were read by the older method, or typed in. The older reading could count prices from after your exit, and miss the start of the trade."}
            </span>
            <Button
              type="button"
              size="sm"
              variant={confirmRemeasure ? "default" : "outline"}
              className="ml-auto h-7 gap-1.5 px-2 text-[12px]"
              disabled={rechecking}
              onClick={() => (confirmRemeasure ? remeasure() : setConfirmRemeasure(true))}
              data-testid="button-remeasure-trade"
            >
              {rechecking ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              {confirmRemeasure ? "Read them again" : "Re-measure"}
            </Button>
            {confirmRemeasure && (
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => setConfirmRemeasure(false)}>
                Keep
              </Button>
            )}
          </div>
        )}

      <CheckPreview
        trade={trade}
        data={marketPreview}
        onClose={(applied) => {
          setMarketPreview(null);
          if (applied) toast({ title: "Applied", description: "The market's answer is on the trade." });
          if (afterPreview) setSuggestion(afterPreview);
          setAfterPreview(null);
        }}
      />

      {suggestion && (
        <MarketSuggestion
          trade={trade}
          changes={suggestion}
          onClose={() => setSuggestion(null)}
        />
      )}

      {/* Managing the stop is a thing you do WHILE a trade is on, so it sits
          with the live figures rather than in the editor. Closed, the moves
          are history and the list below still shows them. */}
      {trade.status === "open" && <StopMover trade={trade} />}

      {!chartFirst && chart}

      {/* Keep record changes out of the position controls. Closed trades
          put their review flags up front, beside the trade being graded. */}
      <div className="flex flex-wrap items-center gap-2">
        {trade.status !== "closed" && reviewFlags}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {(trade.status === "open" || trade.status === "pending") && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 gap-1.5 px-2 text-xs text-muted-foreground sm:h-8 hover:text-destructive"
              onClick={onResolve}
              aria-label="Never filled or cancelled before entry"
              title="It never became a position"
              data-testid="button-view-resolve"
            >
              <Ban className="h-4 w-4" /> Never filled
            </Button>
          )}
          {confirmDelete ? (
            <>
            <Button
              variant="ghost"
              size="sm"
              className="h-9 text-xs sm:h-8"
              disabled={deleteTrade.isPending}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              className="h-9 text-xs sm:h-8"
              // Disabled while in flight: a double click sent two DELETEs and the
              // second came back 404 with nothing said. A failure is said now.
              disabled={deleteTrade.isPending}
              onClick={async () => {
                try {
                  await deleteTrade.mutateAsync(trade.id);
                  onDeleted();
                } catch (err) {
                  reportFailure("Delete", err);
                }
              }}
              data-testid="button-view-delete-confirm"
            >
              {deleteTrade.isPending ? "Deleting…" : "Delete for good?"}
            </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 gap-1.5 px-2 text-xs text-muted-foreground sm:h-8 hover:text-destructive"
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete trade"
              data-testid="button-view-delete"
            >
              <Trash2 className="h-4 w-4" /> Delete trade
            </Button>
          )}
        </div>
      </div>

      {/* The question a finished trade is most often missing, asked where its
          answer is on screen. Gone once answered. */}
      <PlanHitPrompt key={trade.id} trade={trade} />

      {/* A trade sent from the terminal or tracked on the venue: the idea,
          every move on it, and whether leaving it alone would have paid
          more. Once it is over: while it is on, the stop card above is the
          live view, and the verdict has no answer yet. */}
      {trade.status !== "open" && trade.status !== "pending" && <ManagementCard trade={trade} />}

      {/* Orders placed as one trade: the ones it is made of, split off or joined. */}
      {(trade.status === "open" || trade.status === "pending") && <TradeSetCard trade={trade} />}

      {/* The pre-trade gate: asked here too for a tracked position still
          without one, and shown as answered once it has it. */}
      <TradeGateCard trade={trade} />

      {/* ------------------------------ the plan ---------------------------- */}
      {/*
        Side by side only when there is something to put beside. A trade with
        one entry and one exit — most of them — used to sit next to a
        half-page card whose entire contents were the sentence "no scaling
        logged", and an empty column that tall reads as something failing to
        load.
      */}
      <div
        className={`grid gap-4 ${
          trade.fills.length > 0 ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "grid-cols-1"
        }`}
      >
        <Card className="border-card-border bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold tracking-tight">
            {trade.scalp ? "The result" : "Trade details"}
          </h2>

          {/* A scalp was recorded as a result, so there are no levels to draw
              and the four price boxes below would be four zeroes. What it
              made and what it risked is the whole record; everything else on
              this page — notes, screenshots, the verdicts — still applies. */}
          {trade.scalp ? (
            /* The figures are all in the header now, where they can be
               edited. What is left to say is what kind of record this is. */
            <p className="text-[12px] leading-snug text-muted-foreground" data-testid="view-scalp-result">
              Logged as a scalp: a result rather than a set of prices, so there are no levels to
              show. What it made, what it risked and how far it went are at the top. Fill in an
              entry and a stop here and it becomes an ordinary trade.
            </p>
          ) : (
          <>

          {/*
            What price DID, in the same prices as what you decided.

            The strip at the top gives these in R, which is the right unit for
            comparing trades and the wrong one for reading a chart: "+2.00R"
            does not tell you where to look. The plan above is in prices, so
            the four facts are shown as prices here — and they are the
            numbers most often typed in by hand, so they are editable in place
            like the rest.
          */}
          {(trade.mfe != null ||
            trade.mae != null ||
            trade.postExitPeak != null ||
            trade.postExitAdverse != null ||
            trade.status === "closed") && (
            <div
              className="mt-3 grid grid-cols-2 gap-3 border-t border-border/50 pt-3 font-mono text-sm sm:grid-cols-4"
              data-testid="view-path"
            >
              <Fig
                label="Best while in"
                icon="mfe"
                value={trade.mfe != null ? num(trade.mfe) : "—"}
                hint={trade.direction === "short" ? "lowest it got" : "highest it got"}
                testId="view-mfe-price"
                edit={editable("mfe", trade.mfe)}
              />
              <Fig
                label="Worst while in"
                icon="mae"
                value={trade.mae != null ? num(trade.mae) : "—"}
                hint={trade.direction === "short" ? "highest it got" : "lowest it got"}
                testId="view-mae-price"
                edit={editable("mae", trade.mae)}
              />
              <Fig
                label="After exit"
                icon="ranAfter"
                value={trade.postExitPeak != null ? num(trade.postExitPeak) : "—"}
                hint={trade.direction === "short" ? "lowest after you left" : "highest after you left"}
                testId="view-peak-price"
                edit={editable("postExitPeak", trade.postExitPeak)}
              />
              <Fig
                label="Turned against you"
                icon="fellAfter"
                value={trade.postExitAdverse != null ? num(trade.postExitAdverse) : "—"}
                hint={trade.direction === "short" ? "highest after you left" : "lowest after you left"}
                testId="view-adverse-price"
                edit={editable("postExitAdverse", trade.postExitAdverse)}
              />
            </div>
          )}

          {/* Blank because it is early, not because it is missing. The two
              after-exit prices are read once the window has run, so the
              first number written is one that means something. */}
          {aftermathPending(trade) && (
            <p
              className="mt-2 text-[12px] leading-snug text-muted-foreground"
              data-testid="text-aftermath-pending"
            >
              What price did once you were out is read about{" "}
              {fmtWindow(aftermathWindowMs(trade))} after the exit — long enough for the move that
              followed to have happened. Type the prices yourself to settle it now.
            </p>
          )}

          {/*
            The same two bands the editor draws, and the reason the four prices
            above are not enough on their own.

            "Ran on to 226.88" and "best held 220.12" are two numbers you have
            to subtract in your head, against an entry you have to scroll up
            for. On one axis they are a picture: how far the trade went while
            you were in it, how far it went once you were out, and — the whole
            point — whether the second range starts where the first one ended
            or reaches somewhere you never saw.

            "I sat through the move and took the middle" and "it did all its
            work after I left" are different mistakes with different fixes, and
            they look identical as four prices in a row.

            Self-guarding: nothing is drawn without an entry to measure from and
            at least one excursion to measure, so an unlogged trade shows the
            prices and no empty axis.
          */}
          <PathBands
            className="mt-3"
            direction={trade.direction}
            entry={trade.entryPrice}
            stop={trade.initialStop}
            exit={trade.exitPrice}
            mae={trade.mae}
            mfe={trade.mfe}
            postExitPeak={trade.postExitPeak}
            postExitAdverse={trade.postExitAdverse}
          />

          {/* Size and the clock: true of the trade, but not decisions about
              price, so they sit apart from the four that are. */}
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-border/50 pt-2.5 text-[12px] text-muted-foreground">
            {trade.exitPrice != null && (
              <span>
                Size <span className="font-mono text-foreground">{sizeText}</span>
                {sizeHint ? ` · ${sizeHint}` : ""}
              </span>
            )}
            <span>
              {waiting ? "Placed" : "In"} <span className="font-mono text-foreground">{when(trade.entryTime)}</span>
            </span>
            {trade.exitTime && (
              <span>
                Out <span className="font-mono text-foreground">{when(trade.exitTime)}</span>
              </span>
            )}
            {held && <span>held {held}</span>}
          </div>

          {playbookRows.length > 0 && (
            <div className="mt-4" data-testid="view-playbook">
              <p className="mb-1.5 flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
                <ClipboardList className="h-3 w-3" />
                Playbook
              </p>
              <dl className="space-y-1 rounded-md border border-border/60 bg-secondary/20 p-2.5">
                {playbookRows.map(([k, v]) => (
                  <div key={k} className="flex gap-2 text-xs">
                    <dt className="w-28 shrink-0 text-muted-foreground">{k}</dt>
                    <dd className="min-w-0 flex-1 break-words">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          </>
          )}
        </Card>

        {/* --------------------------- how it went -------------------------- */}
        {(trade.fills.length > 0 || trade.orderStory) && (
        <Card className="border-card-border bg-card p-4">
          {trade.fills.length > 0 && (
            <h2 className="mb-3 text-sm font-semibold tracking-tight">
              How it was worked
              <span className="ml-2 font-mono text-[12px] font-normal text-muted-foreground">{trade.fills.length} fills</span>
            </h2>
          )}

          {/* Read off the venue's orders: the stop placed and moved, the take-profits, what closed it. */}
          {trade.orderStory && trade.fills.length === 0 ? (
            <>
              <h2 className="mb-2 text-sm font-semibold tracking-tight">How it was managed</h2>
              <OrderStoryList raw={trade.orderStory} />
            </>
          ) : (
            <>
              {/* A long list folds away by itself: the ledger line below says what it adds up to. */}
              <details open={trade.fills.length <= FOLD_FILLS_OVER} className="group" data-testid="view-fills-fold">
                {trade.fills.length > FOLD_FILLS_OVER && (
                  <summary className="mb-2 cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground" data-testid="view-fills-toggle">
                    <span className="group-open:hidden">Show the {trade.fills.length} fills</span>
                    <span className="hidden group-open:inline">Hide the fills</span>
                  </summary>
                )}
              <ul className="space-y-1" data-testid="view-fills">
                {[...trade.fills]
                  .sort((a, b) => a.time.localeCompare(b.time))
                  .map((f) => (
                    <li
                      key={f.id}
                      className="flex flex-wrap items-center gap-2 border-b border-border/60 py-2 text-xs"
                      data-testid={`view-fill-${f.id}`}
                    >
                      <Badge
                        variant="outline"
                        className={`shrink-0 text-[11px] font-normal ${
                          f.kind === "add"
                            ? "border-sky-500/40 text-sky-400"
                            : "border-gain/40 text-gain"
                        }`}
                      >
                        {f.kind === "add" ? "added" : "took"}
                      </Badge>
                      <span className="font-mono">
                        {maskIfQuote(trade.sizeUnit, num(f.size))}
                        {trade.sizeUnit === "quote" ? " USD" : ""} @ {num(f.price)}
                      </span>
                      <span className="truncate text-[12px] text-muted-foreground">
                        {new Date(f.time).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit", hourCycle: "h23",
                          minute: "2-digit",
                        })}
                        {f.note ? ` · ${f.note}` : ""}
                      </span>
                      <ConfirmButton
                        className="ml-auto"
                        onConfirm={() => deleteFill.mutate(f.id, { onError: failed("Fill delete") })}
                        disabled={deleteFill.isPending}
                        label="Remove this fill"
                        testId={`button-view-delete-fill-${f.id}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </ConfirmButton>
                    </li>
                  ))}
              </ul>
              </details>
              {trade.orderStory && (
                <div className="mb-2">
                  <OrderStoryList raw={trade.orderStory} />
                </div>
              )}
              <p className="mt-2 font-mono text-[12px] text-muted-foreground" data-testid="view-ledger">
                avg entry {num(led.avgEntry)}
                {trade.status === "open" && ` · ${maskIfQuote(trade.sizeUnit, num(led.openQty))} still on`} ·{" "}
                {fmtMoney(led.realizedPnL)} booked{trade.status === "open" ? " so far" : " before the close"}
              </p>

            </>
          )}

        </Card>
        )}
      </div>

      {/* ---------------------------- the words ----------------------------- */}
      {/* Always drawn, empty or not. Hiding the card when there were no words
          meant the trade with nothing written on it — the one worth writing on
          — was the one with nowhere to write. */}
      <Card className="border-card-border bg-card p-4">
        {/* The trade's one note (shared/notes.ts): the why first, then the
            management, the exit and anything seen later. Once it is closed,
            the answers below are read out of it. */}
        <Words
          label="Note"
          value={trade.notes}
          field="notes"
          trade={trade}
          placeholder={`${waiting ? "What would trigger or invalidate the setup?" : trade.status === "open" ? "Why you took it and how you plan to manage it." : "Why you took it, how you managed it and how it ended."} ${COARSE ? "Tap" : "Double-click"} to write.`}
        >
          <RationaleTags tags={parseTags(trade.rationaleTags)} />
        </Words>
        <NoteReadChips trade={trade} extraHighlights={highlights} />
      </Card>

      {/* ---------------------------- the charts ---------------------------- */}
      {/* The gallery labels itself, so this card carries no heading of its own. */}
      <Card className="border-card-border bg-card p-4">
        <TradeImageGallery tradeId={trade.id} surface={onDismiss ? "panel" : "dialog"} />
      </Card>

    </div>
  );
}

/** "0.786 fib · 1h · near coach level 27,100": what the entry sat on when the ticket sent it. Nothing when it sat on nothing. */
function PlacedOn({ raw }: { raw: string | null | undefined }) {
  const c = parseEntryContext(raw);
  const line = c ? contextLine(c) : null;
  if (!c || !line) return null;
  const whose = (l: { source?: string | null } | null) => (l?.source ? ` (${l.source})` : "");
  const hover = [
    c.on ? `On ${levelName(c.on)}${whose(c.on)}` : null,
    ...c.near.map((l) => `Near ${levelName(l)}${whose(l)}`),
    c.stopOn ? `Stop on ${levelName(c.stopOn)}${whose(c.stopOn)}` : null,
    c.targetOn ? `Target on ${levelName(c.targetOn)}${whose(c.targetOn)}` : null,
    c.peg ? `Pegged to ${c.peg}` : null,
    c.from && c.from !== "typed" && c.from !== "pegged" ? `Set up from ${c.from === "drawn" ? "a drawn position" : c.from === "ai" ? "the AI's setup" : c.from === "watch" ? "a watched setup" : "the chat"}` : null,
    `${c.market}${c.tf ? ` ${c.tf}` : ""}, placed ${c.at.slice(0, 16).replace("T", " ")} UTC`,
  ].filter(Boolean);
  return (
    <span className="block min-w-0 font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]" title={hover.join("\n")} data-testid="text-placed-on">
      {line}
    </span>
  );
}
