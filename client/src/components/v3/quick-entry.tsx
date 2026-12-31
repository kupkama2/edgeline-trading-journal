import { useLayout } from "@/lib/layout";
import { TradeRange } from "@/components/trade-range";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { store } from "@/lib/scoped-storage";
import { useAllTrades, useCreateTrade, useStyles } from "@/lib/data";
import { useGuardRails, usePrefs } from "@/lib/prefs";
import { OWN_IDEA, useStyleFilter } from "@/lib/style-filter";
import { useTiltGuard } from "@/components/daily-guard";
import { writeNewTradeDraft } from "@/lib/new-trade-draft";
import { localNow } from "@/components/trade-shared";
import { lastPointValueFor } from "@shared/symbols";
import { tiltSignals } from "@shared/tilt";
import { quickDraft, quickEntry, quickPreview, sideOf, unitFor, type QuickInput, type SizeUnit } from "@shared/quick-entry";

/**
 * The journal's one line for logging: a symbol, three prices, a size.
 *
 * Everything it decides is decided in shared/quick-entry.ts from the helpers
 * the full form uses, and the unit the size is in is always written beside
 * the box. What it cannot decide (the gate, the tilt guard, a contract's
 * size, a trade with no stop) it does not: the button then reads "Continue
 * in the full form" and opens that form holding what was typed.
 */
const ACCOUNT_KEY = "edgeline.lastAccount";
const EMPTY: QuickInput = { symbol: "", direction: "long", directionPicked: false, entry: "", stop: "", target: "", size: "", unit: null, entryType: null };
const BOX = "h-10 font-mono text-base sm:text-sm";

export function QuickEntryBar({ onLogged }: { onLogged?: (id: number) => void }) {
  const focus = useLayout().version === "v5";
  const [v, setV] = useState<QuickInput>(EMPTY);
  const [said, setSaid] = useState<string | null>(null);
  const set = (patch: Partial<QuickInput>) => {
    setSaid(null);
    setV((x) => ({ ...x, ...patch }));
  };
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const create = useCreateTrade();
  const prefs = usePrefs();
  const rails = useGuardRails();
  const { data: all = [] } = useAllTrades();
  const { data: styles = [] } = useStyles();
  const { activeStyleId, activeAccount, activeSource } = useStyleFilter();
  const styleId = activeStyleId ?? styles[0]?.id ?? null;
  const tilt = useTiltGuard(all);
  const symbolRef = useRef<HTMLInputElement | null>(null);

  const remembered = useMemo(() => lastPointValueFor(v.symbol, all), [v.symbol, all]);
  const unit = unitFor(v.symbol, remembered);
  // A unit picked for one symbol is not a pick for the next.
  useEffect(() => setV((x) => (x.unit == null ? x : { ...x, unit: null })), [unit.unit, unit.fixed]);
  const unitNow: SizeUnit = unit.fixed ? unit.unit : (v.unit ?? unit.unit);
  const side = sideOf(v);
  const preview = quickPreview(v);

  // The form's own reading of whether the tilt guard has a say: locked, strict, or two signs on this entry.
  const tiltGuarded = useMemo(() => {
    if (tilt.locked || tilt.meter.state === "strict" || tilt.meter.state === "locked") return true;
    if (!v.symbol.trim()) return false;
    return tiltSignals({ symbol: v.symbol, styleId, entryTime: new Date() }, all, styles.find((s) => s.id === styleId) ?? null, rails).length >= 2;
  }, [tilt.locked, tilt.meter.state, v.symbol, styleId, all, styles, rails]);

  const ctx = () => ({
    gateRequired: prefs.gate.entryCard,
    tiltGuarded,
    remembered,
    styleId,
    account: activeAccount || store.get(ACCOUNT_KEY) || null,
    source: activeSource && activeSource !== OWN_IDEA ? activeSource : null,
    now: new Date().toISOString(),
  });
  const answer = quickEntry(v, ctx());
  const typedAnything = [v.symbol, v.entry, v.stop, v.target, v.size].some((x) => x.trim() !== "");

  const toFullForm = () => {
    const c = ctx();
    if (typedAnything) writeNewTradeDraft(quickDraft(v, c, localNow()));
    navigate("/trade/new");
  };

  const submit = async () => {
    if (create.isPending) return;
    const a = quickEntry(v, ctx());
    if (a.kind === "fix") return setSaid(a.message);
    if (a.kind === "handoff") return toFullForm();
    try {
      const made = await create.mutateAsync({ trade: a.trade as any, mistakeTagIds: [] });
      toast({ title: focus ? "Saved to journal" : "Trade open", description: `${a.trade.symbol} logged.` });
      setV(EMPTY);
      setSaid(null);
      symbolRef.current?.focus();
      if (made?.id) onLogged?.(made.id);
    } catch (err: any) {
      toast({ title: "Not logged: nothing was saved", description: `${String(err?.message ?? err).slice(0, 160)} · what you typed is still here.`, variant: "destructive" });
    }
  };

  const field = (label: string, key: "entry" | "stop" | "target" | "size", testId: string) => (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <Input value={v[key]} onChange={(e) => set({ [key]: e.target.value } as Partial<QuickInput>)} inputMode="decimal" autoComplete="off" className={BOX} data-testid={testId} />
    </label>
  );
  const pill = (on: boolean) => `h-10 flex-1 rounded-md border px-2 text-xs transition-colors ${on ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`;

  return (
    <form
      className="space-y-3 rounded-lg border border-card-border bg-card p-3 max-sm:mb-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && !e.repeat && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      }}
      data-testid="quick-entry"
    >
      <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3 lg:grid-cols-[1fr_1.2fr_1fr_1fr_1fr_1.5fr]">
        <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
          Symbol
          <Input ref={symbolRef} value={v.symbol} onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} autoComplete="off" spellCheck={false} className={BOX} data-testid="quick-symbol" />
        </label>
        <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
          <span>Side{!v.directionPicked && preview ? " · auto" : ""}</span>
          <div className="flex gap-1" role="group" aria-label="Side">
            {(["long", "short"] as const).map((d) => (
              <button key={d} type="button" aria-pressed={side === d} onClick={() => set({ direction: d, directionPicked: true })} className={pill(side === d)} data-testid={`quick-side-${d}`}>
                {d}
              </button>
            ))}
          </div>
        </div>
        {field("Entry", "entry", "quick-entry-price")}
        {field("Stop", "stop", "quick-stop")}
        {field("Target", "target", "quick-target")}
        <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
          <label htmlFor="quick-size-box">{focus ? "Size" : "Size, in " + unit.label(unitNow)}</label>
          <div className="flex gap-1">
            <Input id="quick-size-box" value={v.size} onChange={(e) => set({ size: e.target.value })} inputMode="decimal" autoComplete="off" className={`${BOX} min-w-0 flex-1`} data-testid="quick-size" />
            {/* The unit is never a guess left unsaid: it is on the button, and one press away from the other. */}
            {unit.fixed ? (
              <span className="flex h-10 items-center rounded-md border border-border px-1 text-xs text-muted-foreground sm:px-2" data-testid="quick-unit">
                {unit.label(unitNow)}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => set({ unit: unitNow === "quote" ? "base" : "quote" })}
                title="The unit the size is typed in. Press to switch."
                className="min-h-10 max-w-[48%] rounded-md border border-border px-1 text-xs text-foreground transition-colors [overflow-wrap:anywhere] hover:border-primary/40 sm:px-2"
                data-testid="quick-unit"
              >
                {unit.label(unitNow)}
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex gap-1" role="group" aria-label="Entry type">
          {(["limit", "market"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={v.entryType === k} onClick={() => set({ entryType: v.entryType === k ? null : k })} className={`${pill(v.entryType === k)} flex-none sm:h-8`} data-testid={`quick-type-${k}`}>
              {k}
            </button>
          ))}
        </div>
        <span className="min-w-0 flex-1 text-xs" role="status" data-testid="quick-said">
          {said ? (
            <span className="text-amber-500">{said}</span>
          ) : answer.kind === "handoff" && typedAnything ? (
            <span className="text-muted-foreground">{answer.reason}</span>
          ) : focus && answer.kind === "save" && preview?.rr != null ? (
            <span className="flex items-center gap-2">
              <TradeRange entry={answer.trade.entryPrice} stop={answer.trade.initialStop} target={answer.trade.initialTarget} short={side === "short"} />
              <b className="tabular-nums text-gain">{preview.rr.toFixed(1)}R</b>
            </span>
          ) : preview ? (
            <span className="font-mono text-muted-foreground">
              risks <span className="font-semibold text-foreground">1R</span>
              {preview.rr != null && (
                <>
                  {" "}
                  for <span className="font-semibold text-gain">{preview.rr.toFixed(1)}R</span>
                </>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">{!focus && "Journal only. "}<span className="hidden sm:inline">Ctrl + Enter to log.</span></span>
          )}
        </span>
        <div className="ml-auto flex items-center justify-end gap-3 max-sm:w-full">
          {!(answer.kind === "handoff" && typedAnything) && (
            <button type="button" onClick={toFullForm} className="min-h-9 px-1 text-xs font-medium underline-offset-2 hover:underline" data-testid="quick-full">
              Full form
            </button>
          )}
          <Button type="submit" size="sm" className="h-10 max-sm:flex-1 sm:h-9" disabled={create.isPending} data-testid="quick-log">
            {create.isPending ? "Logging…" : answer.kind === "handoff" && typedAnything ? "Continue in the full form" : focus ? "Save to journal" : "Log trade"}
          </Button>
        </div>
      </div>
    </form>
  );
}
