/**
 * Watching: the setups he wants but has not placed. One line each (market, side, where, how far in R), the marker its
 * side; a click opens its chart and its page (how long, how near to be told, the note, "set it up", the stop). Those
 * that ended show their result; what the skipped ones would have paid is the "missed" figure in the header.
 *
 * A new one is tagged on the market on screen with the + in the header: long or short, at a ratio of the leg (a
 * watched Fib's, or the leg read off the chart) or at a price.
 */
import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { useLocation } from "wouter";
import { autoLeg, DEFAULT_HOURS, DEFAULT_NEAR_R, DEFAULT_RATIO, watchFigure } from "@shared/setup-watch";
import { coeffName, fibUp, type Bar } from "@shared/terminal-rules";
import { FIB_LEVELS, liveFibs, useRules } from "@/lib/terminal-rules";
import { useCreateWatch, usePatchWatch, useStopWatch, useWatches, type WatchView } from "@/lib/setup-watch";
import { setUpTrade } from "@/lib/trade-setup";
import { Segmented } from "@/components/trade-shared";
import { useToast } from "@/hooks/use-toast";
import { parseLooseNumber } from "@shared/loose-number";

const field = "h-7 w-full rounded border border-border/60 bg-background px-1.5 font-mono text-[12px]";
const when = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const market = (coin: string) => coin.replace(/^.*:/, "");
const num = (s: string) => {
  const v = parseLooseNumber(s);
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
};
/** How many of the chart's last bars the leg is read from when no Fib is watched. */
const LEG_BARS = 100;

/** The watch as a ticket: the limit, its stop and target where they are now. Nothing is sent. */
export function setUpWatch(w: Pick<WatchView, "coin" | "params" | "state">): boolean {
  const s = w.state;
  if (s.entry == null || s.stop == null) return false;
  return setUpTrade({ coin: w.coin, side: w.params.long ? "long" : "short", entry: s.entry, stop: s.stop, target: s.target, from: "watch" });
}

export function SetupWatches({ coin, bars }: { coin: string; bars: Bar[] }) {
  const q = useWatches();
  const [, navigate] = useLocation();
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const watches = useMemo(
    () => [...(q.data?.watches ?? [])].sort((a, b) => Number(b.status === "live") - Number(a.status === "live") || Number(b.coin === coin) - Number(a.coin === coin) || b.id - a.id),
    [q.data, coin],
  );
  const missed = q.data?.missed;
  return (
    <div className="border-t border-border/60 bg-card py-1.5" data-testid="setup-watches">
      <div className="flex items-baseline gap-2 px-3 py-1 text-[12px]">
        <span className="font-medium">Watching</span>
        {missed && missed.count > 0 && (
          <span
            className="font-mono text-[11px] text-muted-foreground"
            title={`The setups you watched and did not take, last 30 days: ${missed.forgone.toFixed(1)}R they would have paid, ${missed.avoided.toFixed(1)}R of losses avoided (${missed.count} resolved).`}
            data-testid="watch-missed"
          >
            missed <span className={missed.forgone > 0 ? "text-gain" : ""}>{`+${missed.forgone.toFixed(1)}R`}</span>
          </span>
        )}
        <button type="button" onClick={() => setAdding((v) => !v)} className="ml-auto rounded-md border border-border p-1.5 text-foreground hover:bg-secondary" title={`Watch a setup on ${market(coin)}`} aria-label="Watch a setup" data-testid="watch-add">
          {adding ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        </button>
      </div>
      {adding && <WatchForm coin={coin} bars={bars} onDone={() => setAdding(false)} />}
      {watches.map((w) => {
        const live = w.status === "live";
        const fig = watchFigure(w.status, w.state, q.data?.mids?.[w.coin] ?? null);
        return (
          <div key={w.id}>
            <button
              type="button"
              onClick={() => {
                if (w.coin !== coin) navigate(`/terminal/${encodeURIComponent(w.coin)}`);
                setOpen(open === w.id ? null : w.id);
              }}
              title={w.note || w.name}
              className={`grid w-full grid-cols-[3px_64px_40px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono text-[12px] transition-colors hover:bg-secondary/60 ${open === w.id ? "bg-secondary" : ""} ${live ? "" : "opacity-60"}`}
              data-testid={`watch-${w.id}`}
            >
              <span className={`h-4 rounded-sm ${w.params.long ? "bg-gain" : "bg-loss"}`} />
              <span className="truncate">{market(w.coin)}</span>
              <span className={w.params.long ? "text-gain" : "text-loss"}>{w.params.long ? "long" : "short"}</span>
              <span className="truncate text-muted-foreground">{w.name.replace(/^watch · (long|short) /, "")}</span>
              <span className={`tabular-nums ${w.state.r != null ? (w.state.r >= 0 ? "text-gain" : "text-loss") : live ? "" : "text-muted-foreground"}`}>{fig}</span>
            </button>
            {open === w.id && <WatchPage w={w} onClose={() => setOpen(null)} />}
          </div>
        );
      })}
    </div>
  );
}

/** One watch opened: its settings, what happened, the ticket, and the stop (asked twice). */
function WatchPage({ w, onClose }: { w: WatchView; onClose: () => void }) {
  const patch = usePatchWatch();
  const stop = useStopWatch();
  const { toast } = useToast();
  const [sure, setSure] = useState(false);
  const live = w.status === "live";
  const s = w.state;
  const fail = (title: string) => (err: unknown) => toast({ title, description: String((err as Error)?.message ?? err).slice(0, 200), variant: "destructive" });
  const row = (k: string, v: React.ReactNode) => (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-2">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-mono">{v}</span>
    </div>
  );
  return (
    <div className="space-y-1 border-y border-border/40 bg-background/40 px-3 py-2 text-[12px]" data-testid={`watch-page-${w.id}`}>
      {live && s.phase === "waiting" && (
        <>
          {row(
            "until",
            <input
              key={`h${w.params.expires}`}
              defaultValue={String(Math.max(0, Math.round((w.params.expires - Date.now()) / 360_000) / 10))}
              onBlur={(e) => {
                const h = num(e.target.value);
                if (h != null) patch.mutate({ id: w.id, hours: h }, { onError: fail("Not changed") });
              }}
              inputMode="decimal"
              title={`Hours from now; ends ${when(w.params.expires)}`}
              className={field}
              data-testid="watch-hours"
            />,
          )}
          {row(
            "tell at",
            <input
              key={`n${w.params.nearR}`}
              defaultValue={String(w.params.nearR)}
              onBlur={(e) => {
                const r = num(e.target.value);
                if (r != null) patch.mutate({ id: w.id, nearR: r }, { onError: fail("Not changed") });
              }}
              inputMode="decimal"
              title="Telegram once price is this many R from the limit"
              className={field}
              data-testid="watch-near"
            />,
          )}
        </>
      )}
      {w.note && row("note", w.note)}
      {s.touchedAt != null && row("touched", `${when(s.touchedAt)}${s.taken === false ? " · not taken" : s.taken ? " · taken" : ""}`)}
      {w.status === "expired" && row("ended", "expired untouched")}
      <div className="flex gap-2 pt-1">
        {live && s.phase === "waiting" && (
          <button
            type="button"
            onClick={() => (setUpWatch(w) ? onClose() : toast({ title: "Not set up", description: "The limit has no stop yet.", variant: "destructive" }))}
            className="rounded bg-primary px-2 py-1 text-[12px] font-medium text-primary-foreground hover:bg-primary/90"
            title="Open the ticket filled in with this limit. Nothing is sent until you send it."
            data-testid="watch-setup"
          >
            Set up order
          </button>
        )}
        {live && (
          <button
            type="button"
            disabled={stop.isPending}
            onClick={() => {
              if (!sure) return setSure(true);
              stop.mutateAsync(w.id).then(onClose).catch(fail("Not stopped"));
            }}
            className={`rounded px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 text-white" : "bg-secondary hover:bg-secondary/70"}`}
            data-testid="watch-stop"
          >
            {sure ? "Confirm: stop watching" : "Stop watching"}
          </button>
        )}
      </div>
    </div>
  );
}

/** Tag a setup on the market on screen. */
function WatchForm({ coin, bars, onDone }: { coin: string; bars: Bar[]; onDone: () => void }) {
  const create = useCreateWatch();
  const { toast } = useToast();
  const rulesQ = useRules();
  const fibs = useMemo(() => liveFibs(rulesQ.data?.rules, coin), [rulesQ.data, coin]);
  const [long, setLong] = useState(true);
  /** A ratio of the leg ("0.786"), or "price". */
  const [at, setAt] = useState(String(DEFAULT_RATIO));
  /** The leg: a watched Fib's id, or "" for the leg read off the chart. */
  const [leg, setLeg] = useState("");
  const [price, setPrice] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [hours, setHours] = useState(String(DEFAULT_HOURS));
  const [note, setNote] = useState("");
  const onFib = at !== "price";
  const fitting = fibs.filter((f) => fibUp(f.state) === long);
  const submit = () => {
    const base = { coin, long, nearR: DEFAULT_NEAR_R, hours: num(hours) ?? DEFAULT_HOURS, note };
    let body;
    if (onFib) {
      const fib = fitting.find((f) => String(f.id) === leg) ?? null;
      const read = fib ? null : autoLeg(bars.slice(-LEG_BARS), long);
      if (!fib && !read) return toast({ title: "No leg", description: "The chart has too few bars to read a leg from.", variant: "destructive" });
      body = { ...base, kind: "fib" as const, ratio: Number(at), fibId: fib?.id ?? null, a: read?.a ?? null, b: read?.b ?? null };
    } else {
      const p = num(price);
      if (p == null) return toast({ title: "No price", description: "A price setup needs its price.", variant: "destructive" });
      body = { ...base, kind: "level" as const, price: p, stop: num(stop), target: num(target) };
    }
    create
      .mutateAsync(body)
      .then(onDone)
      .catch((err) => toast({ title: "Not watched", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" }));
  };
  return (
    <div className="space-y-1.5 border-y border-border/40 bg-background/40 px-3 py-2 text-[12px]" data-testid="watch-form">
      <Segmented
        size="sm"
        value={long ? "long" : "short"}
        onChange={(v) => setLong(v === "long")}
        options={[
          { id: "long", label: "long", tone: "text-gain" },
          { id: "short", label: "short", tone: "text-loss" },
        ]}
        ariaLabel="Side"
        testId="watch-side"
      />
      <div className="grid grid-cols-2 gap-1">
        <select value={at} onChange={(e) => setAt(e.target.value)} className={field} aria-label="Where" data-testid="watch-at">
          {FIB_LEVELS.map((c) => (
            <option key={c} value={String(c)}>
              {coeffName(c)} of leg
            </option>
          ))}
          <option value="price">price</option>
        </select>
        {onFib ? (
          <select value={leg} onChange={(e) => setLeg(e.target.value)} className={field} aria-label="Leg" title="The leg the ratio is of; it follows each new high (low) until price comes back to the level" data-testid="watch-leg">
            <option value="">chart leg</option>
            {fitting.map((f) => (
              <option key={f.id} value={String(f.id)}>
                fib {fibUp(f.state) ? "↑" : "↓"} {f.state.a.p}–{f.state.b.p}
              </option>
            ))}
          </select>
        ) : (
          <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="price" className={field} data-testid="watch-price" />
        )}
      </div>
      {!onFib && (
        <div className="grid grid-cols-2 gap-1">
          <input value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" placeholder="stop (1%)" title="Empty: 1% from the price" className={field} data-testid="watch-stop-price" />
          <input value={target} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" placeholder="target (3R)" title="Empty: 3R" className={field} data-testid="watch-target-price" />
        </div>
      )}
      <div className="grid grid-cols-[64px_minmax(0,1fr)] gap-1">
        <input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" title="Hours it is watched" aria-label="Hours" className={field} data-testid="watch-form-hours" />
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="note" maxLength={300} className={field} data-testid="watch-note" />
      </div>
      <button
        type="button"
        disabled={create.isPending}
        onClick={submit}
        className="w-full rounded bg-primary px-2 py-1 text-[12px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
        title={onFib ? "Stop at the leg's start, target at its extreme. Told on Telegram at 0.5R." : "Told on Telegram at 0.5R."}
        data-testid="watch-create"
      >
        Watch {market(coin)}
      </button>
    </div>
  );
}
