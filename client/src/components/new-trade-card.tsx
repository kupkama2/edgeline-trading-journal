import { readNewTradeDraft, writeNewTradeDraft } from "@/lib/new-trade-draft";
import { useAccountBalances } from "@/lib/data";
import { usePrefs } from "@/lib/prefs";
import { GateOverlay } from "@/components/gate";
import { formatGate, type GateRecord } from "@shared/gate";
import { joinNote, whyOf } from "@shared/notes";
import type { PositionRow } from "@shared/positions-read";
import { toInstant } from "@shared/import-parse";
import { fmtPercent, latestEquity, parseRiskBudget, riskPercent } from "@shared/equity";
import { impliedFees } from "@shared/setup-read";
/**
 * The entry card: log a setup by hand or drop a chart and confirm the numbers.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { store } from "@/lib/scoped-storage";
import { useIdleCollapse } from "@/hooks/use-idle-collapse";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useGuardRails } from "@/lib/prefs";
import { ArrowDownRight, ArrowUpRight, Ban, CheckCircle2, ChevronDown, ClipboardList, Clock3, Loader2, Skull, Sparkles } from "lucide-react";
import { useTrades, useMistakeTags, useStyles, useCreateTrade, useAddTradeImage, archiveDataUrl, parseScreenshot, fileToDownscaledDataUrl, analyzeRationale } from "@/lib/data";
import { OWN_IDEA, styleColor, styleName, useStyleFilter } from "@/lib/style-filter";
import { missingRisk, parsePlaybook } from "@shared/trade-helpers";
import { EXIT_REASON_LABELS, fmtAmount } from "@shared/metrics";
import { maskAmount } from "@shared/redact";
import { useDemonGuard, useTiltGuard } from "@/components/daily-guard";
import { fmtCountdown } from "@/components/tilt-meter";
import { signalSentence, tiltSignals } from "@shared/tilt";
import {
  contractFor,
  exposureOf,
  fmtExposure,
  lastPointValueFor,
  looksLikeFuturesContract,
  pointValueFor,
} from "@shared/symbols";
import { dropBracketLegs, type ImportCandidate } from "@shared/import-parse";
import { DateTime24, Dropzone, EXIT_REASONS, RationaleTags, Segmented, TimeField, localNow, num, parseTags, toIso, LABEL_ROW, NoteField } from "@/components/trade-shared";
import { EMPTY_GRADES, GradePicker, type GradeState } from "@/components/grade-picker";
import { AccountPicker, StylePicker } from "@/components/trade-pickers";
import { TradeOutcomeFields } from "@/components/trade-outcome";
import { normalizeSetupTags } from "@shared/setups";
import { splitSourceFromTags } from "@shared/sources";
import { conflictWarning, directionWarning, readDirection } from "@shared/direction";
import { SymbolPicker } from "@/components/symbol-picker";
import { venueOfAccount } from "@shared/hyperliquid";
import { knownHighlights, serializeHighlights } from "@shared/highlights";
import { suggestSize, notionalReadout } from "@shared/sizing";
import { inSessionWindow, windowLabel } from "@shared/session";
import { LevelLabel, LevelLadder, type LevelKind } from "@/components/levels";
import type { EntryType } from "@shared/entry-type";

/* ============================ new trade card ========================== */

const setupFormSchema = z.object({
  symbol: z.string().min(1, "Required"),
  direction: z.enum(["long", "short"]),
  size: z.coerce.number().positive("Must be > 0"),
  /*
   * Prices are read with priceOrNull, not coerced: Number("") is 0, so an
   * empty stop box went to the server as a stop AT ZERO — which passes the
   * "a live trade needs a stop" rule, because 0 is not null, and then every
   * R on the trade is measured against a stop nobody set.
   */
  entryPrice: z.any(),
  initialStop: z.any(),
  initialTarget: z.any(),
  entryTime: z.string().min(1),
  notes: z.string().optional(),
  rationale: z.string().optional(),
});
type SetupForm = z.input<typeof setupFormSchema>;

const RISK_BUDGET_KEY = "edgeline.riskBudget";
/** Typed, in full, to log a plan trade through a strict form. */
const PLAN_WORD = "IN PLAN";
const ACCOUNT_KEY = "edgeline.lastAccount";

/**
 * An empty or half-typed box is not a price.
 *
 * Number("") is 0, and a zero here is a real level rather than an absent one.
 * Coercing would read a cleared stop as a stop AT zero — which the ladder
 * draws as a plan collapsed onto one end of its axis, and which the direction
 * reader would take as a confident vote for "long". Both at exactly the moment
 * the field is being edited.
 */
const priceOrNull = (v: unknown): number | null => {
  const t = String(v ?? "").trim();
  if (t === "") return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
};

const SAVED_EVENT = "edgeline:new-trade-saved";

export function NewTradeCard({
  onOrdersDetected,
  onPositionsDetected,
  onExpandedChange,
  defaultExpanded = false,
  compact = false,
  onCreated,
  narrow = false,
}: {
  onOrdersDetected: (rows: ImportCandidate[]) => void;
  /** Several open positions off a Positions tab, for the batch importer. */
  onPositionsDetected?: (rows: PositionRow[]) => void;
  /** So the page can give the column back when the form is closed. */
  onExpandedChange?: (open: boolean) => void;
  /** Shut, it is one short button in a row of two rather than a full card. */
  compact?: boolean;
  /** Open from the start at /trade/new, where the form IS the page. */
  defaultExpanded?: boolean;
  /** Fired after a successful save, so the overlay can step out of the way. */
  onCreated?: (id: number) => void;
  /**
   * The card is sharing the page with another column, so it has about half
   * the room. Viewport breakpoints cannot see this — the window is wide, the
   * CARD is not — and four fields to a row in a 600px column is what the form
   * looked like when it looked broken. Told rather than guessed, because the
   * page is the only thing that knows how much room it gave.
   */
  narrow?: boolean;
}) {
  const { toast } = useToast();
  const createTrade = useCreateTrade();
  const addImage = useAddTradeImage();
  const [image, setImage] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parsed, setParsed] = useState(false);
  /*
   * The form is a full page of fields and it is idle most of the time — the
   * journal is read far more often than it is written to. So it starts as a
   * single line and opens on demand: a click, or a chart pasted anywhere on
   * the page, which is how a trade usually starts anyway.
   */
  const [expanded, setExpanded] = useState(defaultExpanded);
  /*
   * The gate, hard: the form is under it until every answer is green. One
   * pass per opening of the card — shut it and the next trade is asked
   * again — and the answers go on the trade it saves.
   */
  const prefs = usePrefs();
  const [gate, setGate] = useState<GateRecord | null>(null);
  const gateUp = expanded && prefs.gate.entryCard && gate == null;
  /*
   * The answers stand until the trade they were given for is saved, or the
   * card is shut by hand. They used to go whenever the card folded, and it
   * folds on its own after thirty idle seconds: answer the questions, look
   * at the chart on the exchange, come back, and be asked all over again.
   */
  const hasDraftRef = useRef(false);
  /** What the last screenshot read wrote, so the next read can take it back. */
  const lastRead = useRef<{ fields: Record<string, string>; closed: boolean; pending: boolean } | null>(null);
  useEffect(() => onExpandedChange?.(expanded), [expanded, onExpandedChange]);
  /*
   * The card stays mounted, folded, all session, so the default times were
   * the moment the PAGE loaded: the first trade logged hours later got that
   * time, and the tilt and session checks read it. An empty form opening is
   * now, every time; one with a draft in it keeps what was typed.
   */
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (expanded && !wasExpanded.current && !hasDraftRef.current) {
      form.setValue("entryTime", localNow());
      setExitTime(localNow());
    }
    wasExpanded.current = expanded;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);
  /*
   * And it closes on its own. Opening a trade keeps this page mounted
   * underneath, so a form opened once used to stay open for the whole visit,
   * holding nothing and taking the widest column. Thirty seconds without a
   * hand on it and it folds back to its one line; what was typed stays,
   * and the folded header says so. The rules are in lib/idle.
   */
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  /**
   * Where the trade is in its life, chosen at logging time.
   *
   * A trade goes: placed but not filled -> live -> done. All three are worth
   * logging, and which one you are in decides what the form even asks: a
   * resting order has no exit to grade, and a trade you are recording after
   * the fact should not need creating and then closing as two separate acts.
   */
  const [lifecycle, setLifecycle] = useState<"pending" | "open" | "closed">("open");
  const closedMode = lifecycle === "closed";
  const setClosedMode = (v: boolean | ((c: boolean) => boolean)) =>
    setLifecycle((cur) =>
      (typeof v === "function" ? v(cur === "closed") : v) ? "closed" : "open",
    );
  const [autoClosed, setAutoClosed] = useState(false);
  const [exitPrice, setExitPrice] = useState("");
  const [exitTime, setExitTime] = useState(localNow());
  const [exitReason, setExitReason] = useState<string | null>(null);
  const [grades, setGrades] = useState<GradeState>(EMPTY_GRADES);
  const [selectedDemons, setSelectedDemons] = useState<number[]>([]);
  const [highlights, setHighlights] = useState<string[]>([]);
  const [mae, setMae] = useState("");
  const [mfe, setMfe] = useState("");
  const [postExitPeak, setPostExitPeak] = useState("");
  const [postExitAdverse, setPostExitAdverse] = useState("");
  const [nmo, setNmo] = useState<string | null>(null);
  const [fees, setFees] = useState("");
  /** How it ended, in the trader's words — the closed trade's post-mortem. */
  const [closeNote, setCloseNote] = useState("");
  /** The execution verdict on a trade being logged complete. */
  const [wellTraded, setWellTraded] = useState(false);
  const [readingClose, setReadingClose] = useState(false);
  /** Whose call it was is usually in the rationale; the picker is there for when it is not. */
  const [showSource, setShowSource] = useState(false);
  const { data: demons = [] } = useMistakeTags();

  /* Optional playbook / edge checklist — never required. */
  const [showPlaybook, setShowPlaybook] = useState(false);
  const [pb, setPb] = useState<{
    setupName: string;
    stopLogic: string;
    targetLogic: string;
    confidence: number | null;
    standAside: string;
  }>({ setupName: "", stopLogic: "", targetLogic: "", confidence: null, standAside: "" });
  const { data: allTrades = [] } = useTrades();
  const knownSetups = useMemo(() => {
    const names = new Set<string>();
    for (const t of allTrades) {
      const p = parsePlaybook(t.playbook);
      if (p?.setupName?.trim()) names.add(p.setupName.trim());
    }
    return Array.from(names).sort();
  }, [allTrades]);
  /* Which book this trade belongs to. Falls back to the journal's active style,
     then the first style, so logging stays one-click for a single-book day. */
  const { data: styles = [] } = useStyles();
  const { activeStyleId } = useStyleFilter();
  const [pickedStyleId, setPickedStyleId] = useState<number | null>(null);
  const styleId = pickedStyleId ?? activeStyleId ?? styles[0]?.id ?? null;

  // Retarget the form when the page is scoped to a different book, otherwise a
  // picked style would silently outlive the filter it was chosen under.
  useEffect(() => setPickedStyleId(null), [activeStyleId]);

  // Same lock the R-loss guardrail produces — a repeated demon blocks new
  // entries, but only for the style that produced the streak.
  const guard = useDemonGuard(styleId);
  /*
   * The tilt fail-safe.
   *
   * Tilt is decided at the door, not in next week's stats. The meter reads
   * the day (shared/tilt.ts); the signals read this entry against it. One
   * sign is a question on the form. Two signs, or a meter already at
   * strict, and the entry logs as tilt unless the words IN PLAN are typed —
   * a deliberate act, not a checkbox. Locked, and it logs as tilt only: the
   * trade is still recorded, because it happened, but the numbers never
   * take it. The toggle in the header is the same verdict given freely.
   */
  const tiltGuard = useTiltGuard(allTrades);
  const [tiltMode, setTiltMode] = useState(false);
  const [planWord, setPlanWord] = useState("");

  // Futures are decided in contracts, crypto in USD notional. Defaulted per
  // symbol so the common case needs no click, but always overridable — the
  // guess is from the ticker, and tickers are not a reliable venue signal.
  const [sizeUnit, setSizeUnit] = useState<"base" | "quote">("base");
  /*
   * A unit the screenshot reader stated for a symbol it also set. The unit
   * effect below fires when the symbol lands and would otherwise overwrite a
   * unit the reader had just chosen with the ticker's default — and a size
   * read as "5,093 USDT" booked as 5,093 coins is wrong by a factor of ten.
   */
  const [readUnit, setReadUnit] = useState<{ symbol: string; unit: "base" | "quote" } | null>(null);
  // The risk budget is a account-level habit, not a per-trade fact — it
  // survives reloads so it is typed once, not every morning.
  const [riskBudget, setRiskBudget] = useState<string>(
    () => store.get(RISK_BUDGET_KEY) ?? "",
  );
  // Planned scale-out levels beyond the first target. Most trades have one
  // TP, so this starts empty and only the "+" reveals more rows.
  const [extraTps, setExtraTps] = useState<string[]>([]);
  // Which account the trade runs in. Sticky like the risk budget — you trade
  // the same account all session, so it should not need re-picking per trade.
  const [account, setAccount] = useState<string>(
    () => store.get(ACCOUNT_KEY) ?? "",
  );
  // Scoping the page to an account is a statement about what you are doing
  // now, so a trade logged from that page belongs to it. Without this you can
  // filter to the Apex eval, log a trade, and have it land on whichever
  // account you happened to use last.
  const { activeAccount, activeSource } = useStyleFilter();
  useEffect(() => {
    if (activeAccount) setAccount(activeAccount);
  }, [activeAccount]);
  // Same reasoning for the source: reading Severin's trades and then logging
  // one is almost always logging one of his.
  useEffect(() => {
    // "My own idea" is a filter meaning NO source, not a source called
    // "__own__"; copying it in logged trades out of the view they came from.
    if (activeSource && activeSource !== OWN_IDEA) setSource(activeSource);
  }, [activeSource]);
  // Every account name already on a trade, so picking stays one click and one
  // spelling. Free text underneath it all: no accounts table to administer.
  const [source, setSource] = useState("");
  /** Setups tapped as chips. Merged with whatever the rationale parser finds. */
  const knownSources = useMemo(() => {
    const s = new Set<string>();
    for (const t of allTrades) if (t.source?.trim()) s.add(t.source.trim());
    return Array.from(s).sort();
  }, [allTrades]);

  const knownAccounts = useMemo(() => {
    const names = new Set<string>();
    for (const t of allTrades) if (t.account?.trim()) names.add(t.account.trim());
    return Array.from(names).sort();
  }, [allTrades]);

  const form = useForm<SetupForm>({
    resolver: zodResolver(setupFormSchema) as any,
    defaultValues: {
      symbol: "",
      direction: "long",
      size: "" as any,
      entryPrice: "" as any,
      initialStop: "" as any,
      initialTarget: "" as any,
      entryTime: localNow(),
      notes: "",
      rationale: "",
    },
  });

  const v = form.watch();
  /*
   * Something typed or pasted since the last save. A form that folded itself
   * with half a trade inside must not read as an empty one.
   */
  const hasDraft =
    image != null ||
    [v.symbol, v.size, v.entryPrice, v.initialStop, v.initialTarget, v.rationale, v.notes].some(
      (x) => String(x ?? "").trim() !== "",
    );
  hasDraftRef.current = hasDraft;


  const rails = useGuardRails();
  const tiltSigns = useMemo(() => {
    const typed = v.entryTime ? new Date(v.entryTime) : new Date();
    return tiltSignals(
      {
        symbol: v.symbol ?? "",
        styleId,
        entryTime: Number.isNaN(typed.getTime()) ? new Date() : typed,
      },
      allTrades,
      styles.find((s) => s.id === styleId) ?? null,
      rails,
    );
  }, [v.symbol, v.entryTime, styleId, allTrades, styles, rails]);
  const tiltStrict =
    tiltGuard.meter.state === "strict" ||
    (tiltGuard.meter.state === "locked" && !tiltGuard.locked) ||
    tiltSigns.length >= 2;
  const arguedIn = planWord.trim().toUpperCase() === PLAN_WORD;
  /** What this entry will be saved as. */
  const asTilt = tiltMode || tiltGuard.locked || (tiltStrict && !arguedIn);

  /*
   * Long or short, read off the levels.
   *
   * It is not really a separate decision: a stop under the entry and a target
   * over it IS a long, and there is no other trade those three prices
   * describe. Asking for the direction as well is asking the same question
   * twice, and the second answer is the one that gets left on whatever it
   * happened to default to — which then flips the sign of every R the trade
   * ever reports.
   *
   * Inferred only while the buttons are untouched. The moment somebody picks
   * one they own it, and a form that keeps changing the answer back is a form
   * you cannot use; from then on a disagreement is said out loud instead.
   */
  const [directionPicked, setDirectionPicked] = useState(false);
  // Limit or market, if said; nothing is assumed.
  const [entryType, setEntryType] = useState<EntryType | null>(null);

  /*
   * A half-typed trade, kept.
   *
   * Everything typed here lived in this component and nowhere else, so going
   * to the screener to check a level, or clicking outside the new-trade
   * window, unmounted it and the form came back empty. What is typed is now
   * written down as it is typed and put back when the card mounts again;
   * it is dropped the moment the trade is saved. The screenshot is not
   * kept: it is large, and it can be pasted again.
   */
  const [draftReady, setDraftReady] = useState(false);
  const restoredUnit = useRef<{ symbol: string; unit: "base" | "quote" } | null>(null);
  useEffect(() => {
    if (draftReady) return;
    setDraftReady(true);
    const d = readNewTradeDraft();
    if (!d) return;
    // Held for the symbol, or the unit would be put back to the ticker's default the moment the symbol lands: "0.2 coins" saved as twenty cents.
    if (d.form.symbol.trim()) {
      const held = { symbol: d.form.symbol.trim().toUpperCase(), unit: d.sizeUnit };
      restoredUnit.current = held;
      setReadUnit(held);
    }
    form.reset({ ...form.getValues(), ...d.form } as any);
    setLifecycle(d.lifecycle);
    setSizeUnit(d.sizeUnit);
    setExtraTps(d.extraTps);
    setSource(d.source);
    setEntryType(d.entryType);
    setPickedStyleId(d.styleId);
    setDirectionPicked(d.directionPicked);
    setExitPrice(d.exitPrice);
    setExitReason(d.exitReason);
    setCloseNote(d.closeNote);
    setGate(d.gate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /*
   * Saved in the other copy of this form: what this one shows is that same
   * draft, now a trade. Left on screen, the next keystroke would write it
   * back as a draft and one more click would log the trade a second time.
   */
  const instance = useRef(Math.random().toString(36).slice(2));
  useEffect(() => {
    const onSaved = (e: Event) => {
      if ((e as CustomEvent).detail === instance.current) return;
      restoredUnit.current = null;
      setGate(null);
      setLifecycle("open");
      setExitPrice("");
      setExitReason(null);
      setCloseNote("");
      setPickedStyleId(null);
      setExtraTps([]);
      setSource("");
      setReadUnit(null);
      setDirectionPicked(false);
      setEntryType(null);
      form.reset({ symbol: "", direction: "long", size: "" as any, entryPrice: "" as any, initialStop: "" as any, initialTarget: "" as any, entryTime: localNow(), notes: "", rationale: "" });
    };
    window.addEventListener(SAVED_EVENT, onSaved);
    return () => window.removeEventListener(SAVED_EVENT, onSaved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const typedText = [v.symbol, v.size, v.entryPrice, v.initialStop, v.initialTarget, v.rationale, v.notes].some((x) => String(x ?? "").trim() !== "");
  const draftJson = typedText
    ? JSON.stringify({
        form: { symbol: v.symbol, direction: v.direction, size: v.size, entryPrice: v.entryPrice, initialStop: v.initialStop, initialTarget: v.initialTarget, entryTime: v.entryTime, notes: v.notes, rationale: v.rationale },
        lifecycle,
        sizeUnit,
        extraTps,
        source,
        entryType,
        styleId: pickedStyleId,
        directionPicked,
        exitPrice,
        exitReason,
        closeNote,
        gate,
      })
    : null;
  useEffect(() => {
    if (!draftReady) return;
    writeNewTradeDraft(draftJson);
  }, [draftJson, draftReady]);
  const levelRead = useMemo(
    () =>
      readDirection(priceOrNull(v.entryPrice), priceOrNull(v.initialStop), priceOrNull(v.initialTarget)),
    [v.entryPrice, v.initialStop, v.initialTarget],
  );
  useEffect(() => {
    if (directionPicked || !levelRead.implied) return;
    if (form.getValues("direction") === levelRead.implied) return;
    form.setValue("direction", levelRead.implied as any, { shouldValidate: false });
  }, [levelRead.implied, directionPicked, form]);
  const directionMismatch = directionWarning(
    v.direction === "short" ? "short" : "long",
    levelRead,
  );
  const levelConflict = conflictWarning(levelRead);

  /*
   * What one contract of this symbol is worth, resolved exactly as the server
   * will resolve it on save: the table first, then whatever this symbol was
   * worth the last time it was logged. Computing it here rather than guessing
   * is what makes the 1R below match the broker instead of approximating it.
   */
  const remembered = useMemo(
    () => lastPointValueFor(v.symbol, allTrades),
    [v.symbol, allTrades],
  );
  const spec = contractFor(v.symbol);
  /*
   * A contract the table has never heard of — a broker's own nano listing, say
   * — still has a size, and the journal only has to be told it once. This is
   * that once: it appears only for symbols written like a contract (root plus
   * month code) that aren't recognised, pre-filled with whatever this symbol
   * was worth last time, and it is what makes the R on a nano trade real
   * instead of off by a hundredfold.
   */
  const [customMult, setCustomMult] = useState("");
  /*
   * Size leads; risk reads back.
   *
   * The normal way a trade gets logged is contract, entry, stop, size — the
   * numbers the platform already shows — and what the journal owes you in
   * return is what that costs: the dollar risk, the R:R and the exposure,
   * filled in as you type rather than worked out in your head.
   *
   * Risk-drives-size is the exception, not the rule. Typing a dollar figure
   * into the risk box back-solves the position for the rare "I have $300 to
   * lose on this, how many contracts is that" case, and the × puts it back.
   */
  const [sizeMode, setSizeMode] = useState<"auto" | "manual">("manual");
  /** Empty means "risk is whatever the size works out to". */
  const [riskOverride, setRiskOverride] = useState("");
  /*
   * The account's logged balance, so a budget can be typed as "1%" and so
   * every dollar of risk here can also be read as a share of the account.
   * Nothing is computed from trades: a balance is a snapshot somebody
   * logged in Settings, and without one the percent is simply absent.
   */
  const { data: balances = [] } = useAccountBalances();
  const equity = latestEquity(balances, account);
  const budget = parseRiskBudget(riskOverride, equity);
  useEffect(() => {
    setCustomMult(remembered != null ? String(remembered) : "");
  }, [remembered, v.symbol]);
  const needsMultiplier =
    !spec && sizeUnit === "base" &&
    (remembered != null || looksLikeFuturesContract(v.symbol));
  const typedMult = Number(customMult);
  const perContract =
    needsMultiplier && isFinite(typedMult) && typedMult > 0
      ? typedMult
      : pointValueFor(v.symbol, remembered);
  // A recognised futures root is unambiguous — contracts, always.
  const isFutures = Boolean(v.symbol) && perContract !== 1;
  /*
   * Keyed on the resolved instrument rather than the raw string, so it fires
   * when the symbol genuinely changes and not on every keystroke — otherwise
   * it would fight a unit the user had just switched by hand.
   *
   * A recognised contract is bought in contracts. Anything else is assumed to
   * be a crypto asset, which is decided in USD notional; that is both the far
   * commoner case for an unrecognised ticker here and the recoverable one,
   * since the unit sits one click away.
   */
  const instrumentKey = spec?.root ?? (v.symbol?.trim() ? "unknown" : "");
  useEffect(() => {
    if (instrumentKey === "") return;
    const sym = (v.symbol ?? "").trim().toUpperCase();
    // A restored draft's unit is held in a ref as well: the form shows the symbol a render before the state that holds the unit lands.
    const held = restoredUnit.current && restoredUnit.current.symbol === sym ? restoredUnit.current.unit : null;
    restoredUnit.current = null;
    const read = held ?? (readUnit && readUnit.symbol === sym ? readUnit.unit : null);
    /*
     * An unrecognised ticker is usually a coin, sized in dollars — unless the
     * journal has logged it before as a contract (a point value other than 1),
     * or it is written like one (root plus month code). Defaulting those to
     * dollars hid the contract-size box and saved "2 contracts" as $2.
     */
    const contractLike =
      instrumentKey === "unknown" && ((remembered != null && remembered !== 1) || looksLikeFuturesContract(v.symbol));
    setSizeUnit(read ?? (instrumentKey === "unknown" && !contractLike ? "quote" : "base"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrumentKey]);
  const sized = useMemo(
    () =>
      suggestSize({
        symbol: v.symbol ?? "",
        entryPrice: Number(v.entryPrice),
        initialStop: Number(v.initialStop),
        riskDollars: budget.dollars ?? 0,
        sizeUnit,
        pointValue: perContract,
      }),
    [v.symbol, v.entryPrice, v.initialStop, budget.dollars, sizeUnit, perContract],
  );

  // Keep the size honest to the risk while risk is driving. Writing only on a
  // real change stops this fighting the field the user is typing in.
  useEffect(() => {
    if (sizeMode !== "auto" || !sized) return;
    if (Number(form.getValues("size")) === sized.size) return;
    form.setValue("size", sized.size as any, { shouldValidate: false });
  }, [sized, sizeMode, form]);

  const preview = useMemo(() => {
    const e = Number(v.entryPrice);
    const s = Number(v.initialStop);
    const t = Number(v.initialTarget);
    const sz = Number(v.size);
    if (![e, s, t].every((x) => isFinite(x) && x !== 0)) return null;
    const risk = Math.abs(e - s);
    const reward = Math.abs(t - e);
    if (!risk) return null;

    // 1R has to agree with the broker, so it needs the same two adjustments the
    // stored trade gets: quote-denominated sizes convert to base units, and
    // futures scale by their contract multiplier. Without the multiplier this
    // read $83 on 2 MNQ where the platform said $165 — and it is shown at
    // exactly the moment the size decision is being made.
    const qty = sizeUnit === "quote" ? (e > 0 ? sz / e : 0) : sz;
    const perPoint = qty * perContract;
    return {
      risk,
      rr: reward / risk,
      /*
       * No size is no dollar risk — not a risk of nothing.
       *
       * An empty size box reads as 0, which multiplies out to a real,
       * meaningless "$0" in the two places this feeds: the RISK $ field and
       * the summary under the button. Null instead, so both say they do not
       * know yet rather than quoting a figure nobody can lose.
       */
      riskDollars: isFinite(perPoint) && perPoint > 0 ? risk * perPoint : null,
      // "3 contracts" says nothing about how much Bitcoin that is; this does.
      exposure: fmtExposure(exposureOf(v.symbol, qty, perContract)),
    };
  }, [v.entryPrice, v.initialStop, v.initialTarget, v.size, v.symbol, sizeUnit, perContract]);

  // The size in the unit you did not type, at the entry price.
  const sizeReadout = notionalReadout({
    size: Number(v.size),
    sizeUnit,
    entryPrice: Number(v.entryPrice),
    symbol: v.symbol,
  });

  async function handleFile(file: File) {
    const dataUrl = await fileToDownscaledDataUrl(file);
    setImage(dataUrl);
    setParsing(true);
    setParsed(false);
    try {
      /*
       * A single chart is the common paste, so it must cost one call. The setup
       * read runs first and reports whether the image was actually an orders
       * table; only then does the orders read run. Probing for orders first
       * would put the extra call on the common path instead of the rare one.
       */
      const r = await parseScreenshot(dataUrl, "setup");

      /*
       * Several live positions on one Positions tab go to the batch importer,
       * which lists them a row each. One position stays here: the setup read
       * in hand already describes it.
       */
      const handOffPositions = async () => {
        if (!onPositionsDetected) return false;
        const read = await parseScreenshot(dataUrl, "positions").catch(() => null);
        if ((read?.positions.length ?? 0) < 2) return false;
        onPositionsDetected(read!.positions);
        setImage(null);
        setParsing(false);
        return true;
      };
      if (r.looksLikePositionsTab && (await handOffPositions())) return;

      if (r.looksLikeOrdersTable) {
        const asOrders = await parseScreenshot(dataUrl, "orders").catch(() => null);
        if (asOrders?.isPositionsTab && (await handOffPositions())) return;
        /*
         * Count trades, not rows. A working-orders table draws ONE bracketed
         * order as three rows — the parent plus its inactive take-profit and
         * stop-loss children — and reading that as a batch of three sent a
         * single trade down the wrong path entirely. The prompt asks the model
         * to collapse them; this drops any it still hands back, so the decision
         * does not rest on the model getting it right.
         */
        const many = dropBracketLegs(
          (asOrders?.orders ?? [])
            .filter((o) => o.entryPrice != null && o.direction)
            .map((o) => ({
              symbol: o.symbol ?? "",
              direction: o.direction as "long" | "short",
              size: o.size,
              sizeUnit: o.sizeUnit === "quote" ? "quote" : "base",
              entryPrice: o.entryPrice as number,
              initialStop: o.initialStop ?? null,
              initialTarget: o.initialTarget ?? null,
              entryTime: toInstant(o.entryTime),
              source: "binance-orders" as const,
              raw: "(from screenshot)",
              warnings:
                o.initialStop == null
                  ? ["No stop in the screenshot — add it when it fills."]
                  : [],
            })),
        );
        // Two or more distinct orders is a batch; one is just a trade, and the
        // setup read already in hand describes it better than a re-parse would.
        if (many.length >= 2) {
          onOrdersDetected(many);
          setImage(null);
          setParsing(false);
          return;
        }
      }
      /*
       * What the PREVIOUS read filled in goes first, unless it has been
       * changed by hand since. Fields were only ever written when the new
       * read had a value, so a setup chart read after a closed-position
       * card kept that card's exit, fees and closed state, and a chart
       * with no stop on it kept the last one's stop.
       */
      const prev = lastRead.current;
      if (prev) {
        for (const [k, val] of Object.entries(prev.fields)) {
          if (String(form.getValues(k as any) ?? "") === val) form.setValue(k as any, "" as any);
        }
        if (prev.closed) {
          setClosedMode(false);
          setAutoClosed(false);
          setExitPrice("");
          setExitReason(null);
          setFees("");
        }
        if (prev.pending && lifecycle === "pending") setLifecycle("open");
        setReadUnit(null);
        setDirectionPicked(false);
      }
      const wrote: Record<string, string> = {};
      const put = (k: "symbol" | "entryPrice" | "initialStop" | "initialTarget" | "size", v: unknown) => {
        form.setValue(k, v as any);
        wrote[k] = String(v);
      };

      if (r.symbol) put("symbol", r.symbol);
      if (r.direction) {
        /*
         * A direction read off the chart counts as answered, so the level
         * reader stands down rather than overwriting it a tick later. It is at
         * least as good a source as the levels are — and where the two
         * disagree that is a suspect parse worth a banner, not something to
         * resolve silently in favour of whichever ran last.
         */
        setDirectionPicked(true);
        form.setValue("direction", r.direction);
      }
      if (r.entryPrice != null) put("entryPrice", r.entryPrice);
      if (r.initialStop != null) put("initialStop", r.initialStop);
      if (r.initialTarget != null) put("initialTarget", r.initialTarget);
      if (r.size != null) put("size", r.size);
      if (r.sizeUnit) {
        setReadUnit(r.symbol ? { symbol: r.symbol.trim().toUpperCase(), unit: r.sizeUnit } : null);
        setSizeUnit(r.sizeUnit);
      }
      // A venue's resting limit closes are the plan's scale-outs, nearest first.
      setExtraTps((r.extraTargets ?? []).map(String));
      if (r.entryTime) {
        const d = new Date(r.entryTime);
        if (!isNaN(d.getTime())) {
          d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
          form.setValue("entryTime", d.toISOString().slice(0, 16));
        }
      }

      // An order that has not filled is a pending trade, not an open one.
      if (r.isResting) setLifecycle("pending");

      const detectedClosed = r.isClosed === true && r.exitPrice != null;
      let feesImplied: number | null = null;
      if (detectedClosed) {
        setClosedMode(true);
        setAutoClosed(true);
        setExitPrice(String(r.exitPrice));
        setExitReason(r.exitReason ?? "other");
        /*
         * A position-history card prints the net P&L and never the fees. With
         * the size in coins, the gross is arithmetic and the fees are the
         * difference; see impliedFees for when that answer is trusted.
         */
        if (r.realizedPnl != null && r.direction && r.entryPrice != null && r.size != null && r.sizeUnit === "base") {
          feesImplied = impliedFees({
            direction: r.direction,
            entryPrice: r.entryPrice,
            exitPrice: r.exitPrice as number,
            size: r.size,
            realizedPnl: r.realizedPnl,
          });
          if (feesImplied != null) setFees(String(feesImplied));
        }
        if (r.exitTime) {
          const d = new Date(r.exitTime);
          if (!isNaN(d.getTime())) {
            d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
            setExitTime(d.toISOString().slice(0, 16));
          }
        }
      }

      lastRead.current = { fields: wrote, closed: detectedClosed, pending: r.isResting === true };
      setParsed(true);
      toast({
        title: detectedClosed ? "Completed trade read" : r.isResting ? "Resting order read" : "Chart read",
        description: detectedClosed
          ? feesImplied != null
            ? "An exit was visible — this will be logged as a closed trade. Fees were worked back from the venue's net P&L, so they include funding."
            : "An exit was visible — this will be logged as a closed trade."
          : r.isResting
            ? "Not filled yet — this will be logged as waiting to fill. Check the levels, then confirm."
            : "Check the pre-filled numbers, then confirm.",
      });
    } catch (e: any) {
      toast({
        title: "Couldn't read that chart",
        description: "Fill the fields manually — the screenshot is still attached.",
        variant: "destructive",
      });
    } finally {
      setParsing(false);
    }
  }

  // Paste while collapsed: open, then hand the image straight to the parser.
  // The expanded card has its own dropzone listener, so this one stands down
  // the moment the form is open, and never competes with a dialog's.
  useEffect(() => {
    if (expanded) return;
    function onPaste(e: ClipboardEvent) {
      // A trade window, or a trade open in the list, claims the paste first.
      if (document.querySelector('[role="dialog"], [data-trade-open]')) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (!file) return;
          e.preventDefault();
          setExpanded(true);
          handleFile(file);
          return;
        }
      }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  const [analyzingRationale, setAnalyzingRationale] = useState(false);

  useIdleCollapse({
    active: expanded,
    // Half a trade typed in is a form in use, however long you spend on the
    // chart between two of its fields.
    draft: hasDraft,
    busy: parsing || analyzingRationale || createTrade.isPending,
    card: cardRef,
    body: bodyRef,
    onIdle: () => setExpanded(false),
  });

  const onSubmit = form.handleSubmit(async (values) => {
    const data = setupFormSchema.parse(values);
    let rationaleTags: string[] = [];
    // The box is the trade's one note; its first paragraph is the why, and
    // the why is what the setup tags are read from.
    const note = data.rationale?.trim() || "";
    const rationale = whyOf(note) ?? "";
    if (rationale) {
      setAnalyzingRationale(true);
      rationaleTags = await analyzeRationale(rationale);
      setAnalyzingRationale(false);
    }
    // Chips first, so a setup you tapped deliberately outranks one the parser
    // guessed at; normalising the union means "cc" from the sentence and the
    // "61.8 Fib" chip collapse to one tag instead of two rows in the table.
    rationaleTags = normalizeSetupTags(rationaleTags);
    // A source name typed as a tag is a source, not a setup — same promotion
    // the boot migration did once for history, applied at the door forever,
    // against this journal's own roster of sources.
    const promoted = splitSourceFromTags(rationaleTags, knownSources, source.trim() || null);
    rationaleTags = promoted.tags;
    const finalSource = promoted.source;
    const playbookPayload = {
      setupName: pb.setupName.trim() || undefined,
      stopLogic: pb.stopLogic.trim() || undefined,
      targetLogic: pb.targetLogic.trim() || undefined,
      confidence: pb.confidence ?? undefined,
      standAside: pb.standAside.trim() || undefined,
    };
    const playbookJson = Object.values(playbookPayload).some((v) => v !== undefined)
      ? JSON.stringify(playbookPayload)
      : null;

    // Extra TPs: keep only real prices, in the order they were planned.
    const extras = extraTps.map(Number).filter((x) => isFinite(x) && x > 0);

    const loggingClosed = closedMode && exitPrice !== "" && isFinite(Number(exitPrice));
    if (closedMode && !loggingClosed) {
      toast({ title: "Exit price required", variant: "destructive" });
      return;
    }
    const entryPrice = priceOrNull(values.entryPrice);
    const initialStop = priceOrNull(values.initialStop);
    const initialTarget = priceOrNull(values.initialTarget);
    if (entryPrice == null) {
      toast({ title: "Entry price required", variant: "destructive" });
      return;
    }
    const status = loggingClosed ? "closed" : lifecycle === "pending" ? "pending" : "open";
    // The server's rule, asked here first so the answer is a sentence rather
    // than a 400: an open or closed plan trade needs both levels.
    if (missingRisk({ status, initialStop, initialTarget, tilt: asTilt }).length) {
      toast({
        title: "A stop and a target are needed",
        description: "1R is measured entry-to-stop. Log it as tilt if there was no plan.",
        variant: "destructive",
      });
      return;
    }

    let created: Awaited<ReturnType<typeof createTrade.mutateAsync>>;
    try {
    created = await createTrade.mutateAsync({
      trade: {
        gate: gate ? formatGate(gate) : null,
        styleId,
        symbol: data.symbol.toUpperCase(),
        direction: data.direction,
        size: data.size,
        sizeUnit,
        // Only sent when the table doesn't know this contract; otherwise the
        // server derives it from the symbol, which is the authority.
        ...(needsMultiplier && isFinite(typedMult) && typedMult > 0
          ? { pointValue: typedMult }
          : {}),
        entryPrice,
        // An empty box is no level, never a level at zero.
        initialStop,
        initialTarget,
        tilt: asTilt,
        entryType,
        wellTraded: loggingClosed && !asTilt && wellTraded,
        extraTargets: extras.length ? JSON.stringify(extras) : null,
        account: account.trim() || null,
        source: finalSource,
        highlights: loggingClosed ? serializeHighlights(highlights) : null,
        entryTime: toIso(data.entryTime),
        // Screenshots are parsed, not kept. A base64 chart is ~300x the size of
        // the trade record it produces, and chart replay lives in Tradesly /
        // Edgewonk. The column stays nullable so this can be revisited.
        setupScreenshot: null,
        // The one note. The why is derived from it on the server.
        notes: joinNote(note, data.notes, closeNote),
        rationaleTags: rationaleTags.length ? JSON.stringify(rationaleTags) : null,
        playbook: playbookJson,
        ...(loggingClosed
          ? {
              status: "closed" as const,
              exitPrice: Number(exitPrice),
              exitTime: toIso(exitTime),
              // Unpicked is empty, not "other": the note is read into it once saved.
              exitReason: (exitReason as any) ?? null,
              mae: mae.trim() && isFinite(Number(mae)) ? Number(mae) : null,
              mfe: mfe.trim() && isFinite(Number(mfe)) ? Number(mfe) : null,
              postExitPeak:
                postExitPeak.trim() && isFinite(Number(postExitPeak)) ? Number(postExitPeak) : null,
              // Asked for on the form, and used to be dropped on the way out.
              postExitAdverse:
                postExitAdverse.trim() && isFinite(Number(postExitAdverse)) ? Number(postExitAdverse) : null,
              noManagementOutcome: (nmo as any) ?? null,
              fees: fees.trim() && isFinite(Number(fees)) ? Number(fees) : null,
              entryGrade: grades.entry as any,
              stopGrade: grades.stop as any,
              exitGrade: grades.exit as any,
            }
          : { status: lifecycle === "pending" ? ("pending" as const) : ("open" as const) }),
      },
      mistakeTagIds: loggingClosed ? selectedDemons : [],
    });
    } catch (err: any) {
      // A trade that did not save must say so; the form keeps everything typed.
      toast({
        title: "Not logged — nothing was saved",
        description: `${String(err?.message ?? err).slice(0, 160)} · your entries are still here.`,
        variant: "destructive",
      });
      return;
    }

    // Keep the parsed chart as the trade's setup screenshot — archival
    // quality, lazy-loaded, never in the list payload. Best-effort: a failed
    // attach must not un-save the trade.
    if (image && created?.id) {
      archiveDataUrl(image)
        .then((data) => addImage.mutate({ tradeId: created.id, kind: "setup", data }))
        .catch(() => {});
    }
    toast(
      asTilt
        ? {
            title: "Logged as tilt",
            description: `${data.symbol.toUpperCase()} is in the tilt book — counted, not measured.`,
          }
        : loggingClosed
        ? {
            title: "Closed trade logged",
            description: `${data.symbol.toUpperCase()} recorded end-to-end.`,
          }
        : lifecycle === "pending"
          ? { title: "Order placed", description: `${data.symbol.toUpperCase()} waiting for a fill.` }
          : { title: "Trade open", description: `${data.symbol.toUpperCase()} logged.` },
    );
    if (created?.id) onCreated?.(created.id);
    // Saved: the draft is the trade now, and the gate's answers went with it.
    writeNewTradeDraft(null);
    // The form can be open twice (the journal's card and the overlay) over one draft: the other one is told the draft became a trade.
    window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: instance.current }));
    setGate(null);
    setLifecycle("open");
    setAutoClosed(false);
    setExitPrice("");
    setExitTime(localNow());
    setExitReason(null);
    setGrades(EMPTY_GRADES);
    setSelectedDemons([]);
    setHighlights([]);
    setMae("");
    setMfe("");
    setPostExitPeak("");
    setPostExitAdverse("");
    setNmo(null);
    setFees("");
    setPickedStyleId(null);
    setExtraTps([]);
    setReadUnit(null);
    lastRead.current = null;
    // The account survives the reset on purpose — next trade, same account.
    store.set(ACCOUNT_KEY, account.trim());
    setPb({ setupName: "", stopLogic: "", targetLogic: "", confidence: null, standAside: "" });
    // A new trade is a new blank. Left set, one manual pick would switch the
    // inference off for every trade logged afterwards in the same session.
    setDirectionPicked(false);
    setEntryType(null);
    setTiltMode(false);
    setPlanWord("");
    setCloseNote("");
    setWellTraded(false);
    form.reset({
      symbol: "",
      direction: "long",
      size: "" as any,
      entryPrice: "" as any,
      initialStop: "" as any,
      initialTarget: "" as any,
      entryTime: localNow(),
      notes: "",
      rationale: "",
    });
    setImage(null);
    setParsed(false);
  });

  /** A price field that says what KIND of price it is, in colour and mark. */
  const levelField = (name: keyof SetupForm, kind: LevelKind, label?: string) => (
    <FormField
      control={form.control}
      name={name as any}
      render={({ field }) => (
        <FormItem className="space-y-1">
          <LevelLabel kind={kind} text={label} />
          <FormControl>
            <Input
              {...field}
              type="number"
              step="any"
              inputMode="decimal"
              className="h-9 font-mono text-sm"
              data-testid={`input-${String(name)}`}
              value={(field.value as any) ?? ""}
            />
          </FormControl>
          <FormMessage className="text-[11px]" />
        </FormItem>
      )}
    />
  );

  const numField = (
    name: keyof SetupForm,
    label: string,
    step = "any",
    testId?: string,
  ) => (
    <FormField
      control={form.control}
      name={name as any}
      render={({ field }) => (
        <FormItem className="space-y-1">
          <FormLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
            {label}
          </FormLabel>
          <FormControl>
            <Input
              {...field}
              type="number"
              step={step}
              inputMode="decimal"
              className="h-9 font-mono text-sm"
              data-testid={testId ?? `input-${String(name)}`}
              value={(field.value as any) ?? ""}
            />
          </FormControl>
          <FormMessage className="text-[11px]" />
        </FormItem>
      )}
    />
  );

  return (
    /* min-w-0 is load-bearing. Inside the trade dialog this card is a grid
       item, and a grid item's automatic minimum is its content width — the
       three state pills in one unwrappable row were 371px of min-content,
       which widened the whole dialog past a 390px phone and dragged every
       field in it off the right edge. */
    /* Shut, the whole card opens it — see the note in scalp-log.tsx. Only
       ever opens, so a click that also hits the header button is idempotent,
       and there is no handler at all once the form is showing. */
    <Card
      ref={cardRef}
      onClick={expanded ? undefined : () => setExpanded(true)}
      className={`relative min-w-0 border-card-border bg-card ${
        compact && !expanded ? "p-3" : "p-4 sm:p-5"
      } ${expanded ? "" : "cursor-pointer transition-colors hover:border-primary/40"}`}
    >
      {gateUp && <GateOverlay questions={prefs.gate.questions} where="entry-card" onDone={setGate} onSignal={setGate} testId="entry-gate" />}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <button
          type="button"
          onClick={() =>
            setExpanded((e) => {
              // Shut by hand: the next opening is a new trade, and is asked again.
              if (e) setGate(null);
              return !e;
            })
          }
          aria-expanded={expanded}
          className="group flex min-w-0 items-center gap-2 text-left"
          data-testid="button-toggle-entry"
        >
          <Sparkles className="h-4 w-4 shrink-0 text-primary" />
          <h2 className="text-sm font-semibold tracking-tight">
            {compact && !expanded ? "Setup" : "Log a setup"}
          </h2>
          {/* A kept draft still says so however small the button is: it is the
              one thing you would be sorry to walk past. */}
          {!expanded && (!compact || hasDraft) && (
            <span className="truncate text-[12px] text-muted-foreground" data-testid="text-entry-hint">
              {hasDraft
                ? compact
                  ? "draft kept"
                  : "draft kept · click to continue"
                : "click, or paste a chart"}
            </span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
              expanded ? "" : "-rotate-90"
            }`}
          />
        </button>
        {!expanded && (
          <kbd className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:block">
            ⌘V
          </kbd>
        )}
        <div className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 ${expanded ? "" : "hidden"}`}>
          {parsed && (
            <Badge variant="secondary" className="text-[11px]" data-testid="badge-ai-prefill">
              AI pre-filled · verify
            </Badge>
          )}
          {/* The three states a trade can be logged in. A resting order and a
              trade you are recording after the fact are both real things to
              write down, and neither was reachable before: everything was
              born open, so a pending order had to be logged as live and a
              finished trade had to be created and then closed as two acts. */}
          <Segmented
            size="sm"
            value={lifecycle}
            onChange={(id) => {
              setLifecycle(id);
              setAutoClosed(false);
            }}
            ariaLabel="Trade state"
            options={[
              { id: "pending", label: <><Clock3 className="h-3.5 w-3.5" />Waiting to fill</>, testId: "button-lifecycle-pending" },
              { id: "open", label: <><ArrowUpRight className="h-3.5 w-3.5" />Open</>, testId: "button-lifecycle-open" },
              { id: "closed", label: <><CheckCircle2 className="h-3.5 w-3.5" />Closed</>, testId: "button-lifecycle-closed" },
            ]}
          />
          {/* Tilt: this one should not be taken, or should not have been.
              Logged to be counted, never measured — stop, target and
              playbook stop being asked for, and it goes to the tilt book. */}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={`h-7 gap-1.5 px-2 text-[12px] ${
              tiltMode ? "bg-red-500/15 text-red-400 hover:text-red-400" : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => setTiltMode((t) => !t)}
            data-testid="button-tilt-mode"
            aria-pressed={tiltMode}
            title="A tilt trade: shown and counted like any other, and tallied in the tilt book"
          >
            <Skull className="h-3.5 w-3.5" />
            Tilt
          </Button>
        </div>
      </div>

      {expanded && (
      <div ref={bodyRef}>
      <div className="mt-3" />
      <Dropzone
        testId="dropzone-setup"
        label="Drop a chart screenshot"
        hint="entry, stop and target are read from it."
        compact
        image={image}
        busy={parsing}
        onFile={handleFile}
        onClear={() => {
          setImage(null);
          setParsed(false);
        }}
      />

      <Form {...form}>
        <form
          onSubmit={onSubmit}
          /*
           * Enter does not log the trade.
           *
           * A <form> submits implicitly when Enter is pressed in any input,
           * and typing a number then pressing Enter is what everyone does.
           * The result was a trade created mid-edit, with whatever was filled
           * in so far and the state picker still on its default of "open" —
           * "it just went open without me clicking the button". Logging a
           * trade is a decision, and it takes pressing the button that says
           * so. A textarea needs Enter for its own reasons and never submits
           * implicitly anyway; Enter while the submit button itself has focus
           * IS pressing it.
           */
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const el = e.target as HTMLElement | null;
            const tag = el?.tagName;
            if (tag === "TEXTAREA" || tag === "BUTTON") return;
            e.preventDefault();
          }}
          className="mt-4 space-y-4"
        >
          <div className={`grid gap-3 ${narrow ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
            <FormField
              control={form.control}
              name="symbol"
              render={({ field }) => (
                <FormItem className="space-y-1">
                  <FormLabel className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>
                    Symbol
                  </FormLabel>
                  <FormControl>
                    <SymbolPicker
                      value={(field.value as string) ?? ""}
                      onChange={field.onChange}
                      trades={allTrades}
                      venue={venueOfAccount(account)}
                      onBlur={field.onBlur}
                      name={field.name}
                      placeholder="NQ, MBTZ6, SOL…"
                      className="h-9 font-mono text-sm uppercase"
                    />
                  </FormControl>
                  <FormMessage className="text-[11px]" />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="direction"
              render={({ field }) => (
                <FormItem className="min-w-0 space-y-1">
                  <div className={`${LABEL_ROW} justify-between gap-2`}>
                    <FormLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Direction
                    </FormLabel>
                    {/* Says WHY the buttons moved on their own. A control that
                        changes without being touched and does not account for
                        itself reads as a glitch, and the trader stops trusting
                        the one field whose sign flips every R in the trade. */}
                    {!directionPicked && levelRead.implied && (
                      <span
                        className="min-w-0 truncate text-[11px] uppercase tracking-wider text-muted-foreground"
                        title={`Read from your ${levelRead.from.join(" and ")}`}
                        data-testid="text-direction-auto"
                      >
                        from the {levelRead.from.join(" + ")}
                      </span>
                    )}
                  </div>
                  <Segmented
                    className="h-9"
                    value={field.value as "long" | "short"}
                    onChange={(d) => {
                      setDirectionPicked(true);
                      field.onChange(d);
                    }}
                    ariaLabel="Direction"
                    options={[
                      { id: "long", label: <><ArrowUpRight className="h-3.5 w-3.5" />Long</>, tone: "text-emerald-400", testId: "button-direction-long" },
                      { id: "short", label: <><ArrowDownRight className="h-3.5 w-3.5" />Short</>, tone: "text-red-400", testId: "button-direction-short" },
                    ]}
                  />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name={"size" as any}
              render={({ field }) => (
                <FormItem className="space-y-1">
                  {/*
                   * Two ways to say how big the trade is, in one field: the
                   * size, or the dollars it risks — the size is then solved
                   * from the entry and the stop. Whichever you type, the
                   * other is the line underneath.
                   */}
                  <div className="flex h-5 items-center justify-between gap-1">
                    <Segmented
                      size="xs"
                      value={sizeMode}
                      onChange={(m) => {
                        if (m === sizeMode) return;
                        setSizeMode(m);
                        if (m === "manual") setRiskOverride("");
                        else setRiskOverride(store.get(RISK_BUDGET_KEY) ?? (preview?.riskDollars ? String(Math.round(preview.riskDollars)) : ""));
                      }}
                      ariaLabel="Size by"
                      options={[
                        { id: "manual", label: "Size", testId: "button-size-mode-size" },
                        { id: "auto", label: "Risk $", testId: "button-size-mode" },
                      ]}
                    />
                    {sizeMode === "manual" && (
                    // A futures contract has no notional sizing — you buy 2
                    // contracts, never "$2 of MNQ". Offering it produced a
                    // real but meaningless 1R of $0.
                    <Segmented
                      size="xs"
                      value={sizeUnit}
                      onChange={setSizeUnit}
                      ariaLabel="Size in"
                      options={[
                        { id: "base", label: isFutures ? "contracts" : "units", testId: "button-size-unit-base" },
                        {
                          id: "quote",
                          label: "usd",
                          disabled: isFutures,
                          title: isFutures ? "Futures are sized in contracts" : undefined,
                          testId: "button-size-unit-quote",
                        },
                      ]}
                    />
                    )}
                  </div>
                  {sizeMode === "auto" ? (
                    <Input
                      value={riskOverride}
                      onChange={(e) => {
                        setRiskOverride(e.target.value);
                        if (e.target.value.trim() !== "") store.set(RISK_BUDGET_KEY, e.target.value);
                      }}
                      placeholder={store.get(RISK_BUDGET_KEY) ?? "300"}
                      inputMode="decimal"
                      className="h-9 font-mono text-sm"
                      data-testid="input-risk-budget"
                    />
                  ) : (
                  <FormControl>
                    <Input
                      {...field}
                      onChange={(e) => {
                        // Touching the field is the clearest possible statement
                        // that this position is fixed and the risk is whatever
                        // it works out to be.
                        setSizeMode("manual");
                        field.onChange(e);
                      }}
                      type="number"
                      step="any"
                      inputMode="decimal"
                      className="h-9 font-mono text-sm"
                      data-testid="input-size"
                    />
                  </FormControl>
                  )}
                  <FormMessage className="text-[11px]" />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="entryTime"
              render={({ field }) => (
                <FormItem className="space-y-1">
                  <FormLabel className="flex h-5 items-center text-[11px] uppercase tracking-wider text-muted-foreground">
                    Entry time
                  </FormLabel>
                  <DateTime24
                    value={(field.value as string) ?? ""}
                    onChange={field.onChange}
                    testId="input-entry-time"
                    className="h-9"
                  />
                </FormItem>
              )}
            />
            {needsMultiplier && (
              <div className="space-y-1" data-testid="field-contract-multiplier">
                <label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  Contract size
                </label>
                <Input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={customMult}
                  onChange={(e) => setCustomMult(e.target.value)}
                  placeholder="0.01"
                  className="h-9 font-mono text-sm"
                  data-testid="input-contract-multiplier"
                />
                <p className="text-[11px] leading-snug text-muted-foreground">
                  What one contract holds — 0.01 for a nano Bitcoin. Saved with the trade
                  and reused for this symbol from now on.
                </p>
              </div>
            )}
            <FormField
              control={form.control}
              name="entryPrice"
              render={({ field }) => (
                <FormItem className="space-y-1">
                  {/* How it was (or will be) entered, beside the price it was entered at. Optional: unset is "not said". */}
                  <LevelLabel kind="entry">
                    <Segmented
                      size="xs"
                      value={entryType}
                      onChange={(t) => setEntryType((cur) => (cur === t ? null : t))}
                      ariaLabel="Entered with"
                      options={[
                        { id: "limit", label: "Lmt", title: "A limit that rested on the book. Click again to unset.", testId: "button-entry-type-limit" },
                        { id: "market", label: "Mkt", title: "At market: took what was there. Click again to unset.", testId: "button-entry-type-market" },
                      ]}
                    />
                  </LevelLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="number"
                      step="any"
                      inputMode="decimal"
                      className="h-9 font-mono text-sm"
                      data-testid="input-entryPrice"
                      value={(field.value as any) ?? ""}
                    />
                  </FormControl>
                  <FormMessage className="text-[11px]" />
                </FormItem>
              )}
            />
            {levelField("initialStop", "stop")}

            {/* First target plus optional extra TPs. TP1 stays the target the
                R:R math runs on; the extras are the levels the partials are
                planned at, so they read TP2/TP3 the way a bracket order does. */}
            <FormField
              control={form.control}
              name="initialTarget"
              render={({ field }) => (
                <FormItem className="space-y-1">
                  <LevelLabel kind="target" text={extraTps.length > 0 ? "TP1" : "Target"}>
                    {extraTps.length < 3 && (
                      <button
                        type="button"
                        onClick={() => setExtraTps((x) => [...x, ""])}
                        title="Add another take-profit level"
                        data-testid="button-add-tp"
                        className="rounded px-1 text-[12px] leading-none text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                      >
                        +
                      </button>
                    )}
                  </LevelLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="number"
                      step="any"
                      inputMode="decimal"
                      className="h-9 font-mono text-sm"
                      data-testid="input-initialTarget"
                      placeholder="1R if blank"
                      value={(field.value as any) ?? ""}
                    />
                  </FormControl>
                  <FormMessage className="text-[11px]" />
                </FormItem>
              )}
            />
            {extraTps.map((tp, i) => (
              <div key={i} className="space-y-1">
                <LevelLabel kind="tp" text={`TP${i + 2}`}>
                  <button
                    type="button"
                    onClick={() => setExtraTps((x) => x.filter((_, j) => j !== i))}
                    title="Remove this level"
                    data-testid={`button-remove-tp-${i}`}
                    className="rounded px-1 text-[12px] leading-none text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    ×
                  </button>
                </LevelLabel>
                <Input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={tp}
                  onChange={(e) =>
                    setExtraTps((x) => x.map((v, j) => (j === i ? e.target.value : v)))
                  }
                  className="h-9 font-mono text-sm"
                  data-testid={`input-extra-tp-${i}`}
                />
              </div>
            ))}

            {/* The other half of the size pair, worked out, in the cell the
                row has left: what the figures above come to. Under the Size
                field it broke the row's line; here it completes it. */}
            <div className="space-y-1" data-testid="field-position">
              <div className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>Position</div>
              <div className="flex h-9 min-w-0 flex-col justify-center overflow-hidden rounded-md border border-border/60 bg-secondary/20 px-3 font-mono text-[12px] leading-tight tabular-nums">
                {sizeMode === "auto" ? (
                  sized ? (
                    <>
                      <span className="truncate" data-testid="text-sized-from-risk">
                        {sized.sizeUnit === "base"
                          ? `${sized.size} ${isFutures ? (sized.size === 1 ? "contract" : "contracts") : "units"}`
                          : fmtAmount(sized.size, 0)}
                      </span>
                      {sized.sizeUnit === "base" && sized.size > 0 && isFutures && <span className="truncate text-[11px] text-muted-foreground">risks {fmtAmount(sized.actualRiskDollars, 0)}</span>}
                      {sized.sizeUnit === "base" && sized.size === 0 && (
                        <span className="truncate text-[11px] text-amber-500" data-testid="text-stop-too-far">
                          stop too far: 1 contract risks {fmtAmount(sized.perUnitRisk, 0)}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="truncate text-muted-foreground">from entry and stop</span>
                  )
                ) : preview ? (
                  <>
                    <span className="truncate" data-testid="text-derived-risk">
                      {sizeReadout ? (maskAmount() ?? sizeReadout.replace(/ at entry$/, "")) : `risk ${fmtAmount(preview.riskDollars, 0)}`}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {sizeReadout ? `risk ${fmtAmount(preview.riskDollars, 0)}` : ""}
                      {spec && <>{sizeReadout ? " · " : ""}{spec.label}</>}
                    </span>
                  </>
                ) : sizeReadout ? (
                  <span className="truncate" data-testid="text-size-readout">
                    {maskAmount() ?? sizeReadout.replace(/ at entry$/, "")}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </div>
            </div>

            {/* The plan, to scale, the moment there is a plan to draw. Two
                prices are two numbers to subtract; a risk leg nearly as long
                as the reward leg is a trade you want to notice BEFORE you take
                it rather than in the review afterwards. */}
            <div className={narrow ? "col-span-2" : "col-span-2 sm:col-span-4"}>
              <LevelLadder
                bare
                direction={v.direction}
                entry={priceOrNull(v.entryPrice)}
                stop={priceOrNull(v.initialStop)}
                target={priceOrNull(v.initialTarget)}
                extraTps={extraTps.map((t) => priceOrNull(t))}
              />
            </div>



            {/*
                The levels and the direction disagreeing.

                Two different faults with two different sentences, because the
                advice differs. A stated direction against one readable level
                is "your stop is on the wrong side" — actionable. Both levels
                on the same side of the entry is "one of these three prices is
                a typo", and nothing here can say which, so pointing at the
                stop would be a confident wrong answer.

                This is the one field whose sign flips every R the trade will
                ever report, and getting it wrong does not look wrong on the
                row — it looks like a different trade that happened to you.
            */}
            {(levelConflict || directionMismatch) && (
              <div
                className={`${narrow ? "col-span-2" : "col-span-2 sm:col-span-4"} flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-1.5 text-[12px] leading-snug text-amber-500`}
                data-testid="warning-direction"
              >
                <Ban className="mt-px h-3 w-3 shrink-0" />
                <span>{levelConflict ?? directionMismatch}</span>
              </div>
            )}

            {/* The hour-of-day stats prove where the money leaks; the window
                turns that into a nudge at the moment of the decision. A
                warning, not a lock: outside-hours trades exist, but they
                should never happen absent-mindedly. */}
          {(() => {
              const style = styles.find((s) => s.id === styleId);
              if (!style) return null;
              const when = v.entryTime ? new Date(v.entryTime) : new Date();
              const inside = inSessionWindow(when, style.sessionStart, style.sessionEnd);
              if (inside !== false) return null;
              return (
                <div
                  className={`${narrow ? "col-span-2" : "col-span-2 sm:col-span-4"} flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-1.5 text-[12px] text-amber-500`}
                  data-testid="warning-session-window"
                >
                  <Clock3 className="h-3 w-3 shrink-0" />
                  Outside the {style.name} window (
                  {windowLabel(style.sessionStart, style.sessionEnd)}). Your best trades in this
                  book happen inside it — is this one planned, or just there?
                </div>
              );
            })()}
          </div>

          <FormField
            control={form.control}
            name="rationale"
            render={({ field }) => (
              <FormItem className="space-y-1">
                <FormLabel className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>
                  Note
                </FormLabel>
                <FormControl>
                  <NoteField
                    value={(field.value as string) ?? ""}
                    onChange={field.onChange}
                    onBlur={field.onBlur}
                    name={field.name}
                    placeholder={"Why you are taking it — the level, the read, the trigger.\nKeep adding as you manage and close it."}
                    hint="Start with the why, then keep adding as you manage and close it. Tags, source and grades are read from it."
                    minHeight="min-h-[88px]"
                    testId="input-rationale"
                  />
                </FormControl>
              </FormItem>
            )}
          />

          {/* Where it ran, which book it belongs to, whose call it was: one
              row on the same grid as the figures above, labels one height. */}
          <div className={`grid gap-3 ${narrow ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
            {styles.length > 0 && (
              <div className="min-w-0 space-y-1" data-testid="section-style-picker">
                <p className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>Style</p>
                <StylePicker styles={styles} value={styleId} onChange={(id) => id != null && setPickedStyleId(id)} size="h-9 w-full" />
              </div>
            )}
            <div className="min-w-0 space-y-1" data-testid="section-account-picker">
              <p className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>Account</p>
              <AccountPicker value={account} onChange={setAccount} known={knownAccounts} size="h-9 w-full" />
            </div>
            {/* Whose call it was. Usually said in the note and pulled out
                from there; the picker is one click away for when the name
                is not one the journal knows yet. */}
            <div className="min-w-0 space-y-1" data-testid="section-source-picker">
              <p className={`${LABEL_ROW} text-[11px] uppercase tracking-wider text-muted-foreground`}>Source</p>
              {showSource || source.trim() ? (
                <AccountPicker
                  value={source}
                  onChange={setSource}
                  known={knownSources}
                  testIdPrefix="source"
                  placeholder="e.g. Daniel, Severin, CBS, UB"
                  emptyLabel="My own idea"
                  newLabel="+ New source…"
                  size="h-9 w-full"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setShowSource(true)}
                  className="flex h-9 w-full items-center rounded-md border border-dashed border-border/70 px-3 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                  data-testid="button-show-source"
                >
                  + whose call
                </button>
              )}
            </div>
          </div>

          {closedMode && (
            /* A strip, not a box. The three questions below are boxes of
               their own now, and a box around three boxes reads as a nesting
               level that means nothing — the emerald line still says which
               mode you are in, which is all it was ever saying. */
            <div className="space-y-3" data-testid="section-exit-fields">
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <p className="text-[12px] font-semibold text-emerald-400">
                  {autoClosed
                    ? "Exit detected in the screenshot — logging as a closed trade"
                    : "Logging a completed trade"}
                </p>
              </div>

              {/* The same questions, in the same order, as closing a trade
                  that was already open — because they are the same act. */}
              <TradeOutcomeFields
                exitPrice={exitPrice}
                setExitPrice={setExitPrice}
                exitTime={exitTime}
                setExitTime={setExitTime}
                exitReason={exitReason}
                setExitReason={setExitReason}
                mae={mae}
                setMae={setMae}
                mfe={mfe}
                setMfe={setMfe}
                postExitPeak={postExitPeak}
                postExitAdverse={postExitAdverse}
                setPostExitAdverse={setPostExitAdverse}
                setPostExitPeak={setPostExitPeak}
                nmo={nmo}
                setNmo={setNmo}
                fees={fees}
                setFees={setFees}
                grades={grades}
                setGrades={setGrades}
                demons={demons}
                demonIds={selectedDemons}
                setDemonIds={setSelectedDemons}
                highlights={highlights}
                setHighlights={setHighlights}
                extraHighlights={knownHighlights(allTrades)}
                testPrefix="new"
                autoPath={!isFutures}
                onReading={setReadingClose}
                wellTraded={wellTraded}
                setWellTraded={setWellTraded}
                tilt={asTilt}
                entryTime={v.entryTime}
                timing={{
                  direction: v.direction === "short" ? "short" : "long",
                  entryPrice: isFinite(Number(v.entryPrice)) ? Number(v.entryPrice) : null,
                  initialStop: isFinite(Number(v.initialStop)) ? Number(v.initialStop) : null,
                  initialTarget: isFinite(Number(v.initialTarget)) ? Number(v.initialTarget) : null,
                }}
              />
            </div>
          )}

          {/* What THIS entry will earn, lighting up as the fields fill. The
              reward is visible before the act completes — the goal-gradient
              effect — and it doubles as a definition of "complete entry" that
              never needs a manual. All process; none of it reads the P&L. */}
          {(() => {
            const hasNum = (x: unknown) => x !== "" && isFinite(Number(x));
            const parts = [
              { label: "the why", pts: 10, on: Boolean(v.rationale?.trim()) },
              { label: "stop + target", pts: 5, on: hasNum(v.initialStop) && hasNum(v.initialTarget) },
              { label: "chart", pts: 5, on: Boolean(image) },
              ...(closedMode
                ? [
                    { label: "named exit", pts: 10, on: Boolean(exitReason) },
                    {
                      label: "clean — no demons",
                      pts: 5,
                      on: Boolean(exitReason) && selectedDemons.length === 0,
                    },
                  ]
                : []),
            ];
            const earned = parts.filter((p) => p.on).reduce((a, p) => a + p.pts, 0);
            if (asTilt) {
              return (
                <span className="font-mono text-[11px] text-muted-foreground" data-testid="meter-entry-xp">
                  This entry: <span className="font-semibold text-foreground">+0 XP</span> — a tilt
                  trade is outside the score.
                </span>
              );
            }
            return (
              <div
                className="flex flex-wrap items-center gap-1.5"
                data-testid="meter-entry-xp"
              >
                <span className="font-mono text-[11px] text-muted-foreground">
                  This entry: <span className="font-semibold text-foreground">+{earned} XP</span>
                </span>
                {parts.map((part) => (
                  <span
                    key={part.label}
                    className={`rounded-full border px-1.5 py-0.5 text-[11px] transition-colors duration-300 ${
                      part.on
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border/60 text-muted-foreground/50"
                    }`}
                    data-testid={`xp-part-${part.label.split(" ")[0]}`}
                  >
                    {part.on ? "✓ " : ""}
                    {part.label} +{part.pts}
                  </span>
                ))}
              </div>
            );
          })()}

          {/* The fail-safe, where the decision is made. Amber is a question,
              red is a verdict: the entry will be saved as tilt unless the
              plan word is typed — and under a lock, whatever is typed. */}
          {(tiltSigns.length > 0 || tiltStrict || tiltGuard.locked || tiltMode) && (
            <div
              className={`space-y-2 rounded-md border px-3 py-2.5 text-[12px] leading-snug ${
                tiltGuard.locked
                  ? "border-destructive/60 bg-destructive/10 text-destructive"
                  : asTilt
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-amber-500/40 bg-amber-500/5 text-amber-500"
              }`}
              data-testid="banner-tilt"
              data-as-tilt={asTilt}
            >
              <p className="flex items-start gap-1.5 text-sm font-bold tracking-tight">
                <Skull className="mt-px h-4 w-4 shrink-0" />
                <span>
                  {tiltGuard.locked
                    ? `Locked. Go take a walk — ${fmtCountdown(tiltGuard.remainingMs)} left. This logs as tilt, or not at all.`
                    : tiltMode
                      ? "Logging as tilt: counted, never measured."
                      : tiltStrict
                        ? "Strict. This logs as tilt unless you say it is in the plan."
                        : "Are you sure about this one?"}
                </span>
              </p>
              {tiltSigns.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5" data-testid="list-tilt-signals">
                  {tiltSigns.map((sig) => (
                    <li key={sig.kind}>{signalSentence(sig)}</li>
                  ))}
                </ul>
              )}
              {tiltMode && (
                <p>No stop, target or playbook needed. It is counted like any other trade and tallied in the tilt book.</p>
              )}
              {tiltStrict && !tiltGuard.locked && !tiltMode && (
                <label className="flex flex-wrap items-center gap-2">
                  <span>
                    Type <span className="font-mono font-semibold">{PLAN_WORD}</span> to log it as a plan
                    trade anyway:
                  </span>
                  <Input
                    value={planWord}
                    onChange={(e) => setPlanWord(e.target.value)}
                    className="h-7 w-28 font-mono text-[12px] uppercase"
                    placeholder={PLAN_WORD}
                    data-testid="input-plan-word"
                  />
                </label>
              )}
            </div>
          )}

          {/* Same reason as the editor's: this form is long, and the button
              that finishes it should not be a thing you scroll to find. It
              sticks to the bottom of whatever is scrolling — the page, or the
              overlay when the form is opened inside one. */}
          <div
            className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-3 border-t border-border/70 bg-card/95 px-4 py-3 backdrop-blur sm:-mx-5 sm:px-5"
            data-testid="bar-entry-save"
          >
            <Button
              type="submit"
              className="h-9 flex-1 min-w-[9rem] text-xs font-semibold"
              disabled={createTrade.isPending || analyzingRationale || readingClose || guard.locked}
              data-testid="button-save-trade"
            >
              {(createTrade.isPending || analyzingRationale) && (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              )}
              {/* The button says what it will actually do, because the three
                  lifecycles produce three different records. */}
              {guard.locked
                ? "Locked — acknowledge the demon"
                : asTilt
                  ? "Log as tilt"
                  : lifecycle === "closed"
                  ? "Log closed trade"
                  : lifecycle === "pending"
                    ? "Place order"
                    : "Open trade"}
            </Button>
            {preview && (
              <div
                className="flex items-center gap-3 font-mono text-[12px] text-muted-foreground"
                data-testid="text-risk-preview"
              >
                {/*
                    Money first, and the price distance said to be one.

                    This row opened with "Risk 417.40" — the stop distance in
                    price, no unit — sitting beside "1R $103". Two numbers, one
                    labelled "Risk" and the other carrying the dollar sign, and
                    the trade risked $103. Read left to right it says you are
                    about to risk four hundred dollars, at the exact moment the
                    size is being chosen: the one number here that must not be
                    misread.

                    So the word "Risk" now belongs to the money, which is what
                    it means everywhere else in the journal, and the distance
                    keeps its place while saying what it measures. The separate
                    1R is gone because it was the same figure twice.
                */}
                <span>
                  Risk{" "}
                  <span className="text-foreground">
                    {preview.riskDollars != null ? fmtAmount(preview.riskDollars, 0) : "—"}
                  </span>
                  {/* The same risk as a share of the account, once a balance
                      is logged — the number the sizing read is really about. */}
                  {riskPercent(preview.riskDollars, equity) != null && (
                    <span data-testid="text-risk-percent">
                      {" "}({fmtPercent(riskPercent(preview.riskDollars, equity))})
                    </span>
                  )}
                </span>
                {budget.percent != null && equity == null && (
                  <span className="text-amber-500" data-testid="text-budget-needs-balance">
                    {budget.percent}% of what? log this account's balance in Settings
                  </span>
                )}
                <span title="how far the stop is from the entry, in price">
                  stop <span className="text-foreground">{num(preview.risk)}</span> pts
                </span>
                <span>
                  R:R{" "}
                  <span className={preview.rr >= 2 ? "text-emerald-400" : "text-foreground"}>
                    {num(preview.rr, 1)}
                  </span>
                </span>
                {preview.exposure && (
                  <span
                    data-testid="text-exposure"
                    title={
                      spec
                        ? `${spec.label} — ${spec.pointValue} ${spec.unit} per contract`
                        : `${perContract} per contract, remembered from your last ${v.symbol} trade`
                    }
                  >
                    = <span className="text-foreground">{preview.exposure}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {guard.locked && guard.demon && (
            <p
              className="flex items-start gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 px-2.5 py-2 text-[12px] font-semibold leading-snug text-destructive"
              data-testid="text-new-trade-locked"
            >
              <Ban className="mt-px h-3.5 w-3.5 shrink-0" />
              New {styleName(styles, styleId)} entries are blocked: “{guard.demon.name}” has
              hit {guard.demon.currentStreak} trades in a row in this style. Acknowledge it on
              the guard card above to unlock — your other styles are unaffected.
            </p>
          )}
        </form>
      </Form>
      </div>
      )}
    </Card>
  );
}

