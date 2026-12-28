/**
 * A coach's trade, taken from where it was read: his entry (a price, or a zone to spread entries across), his stop
 * and target, and how the bits are sized; sent to Hyperliquid and Ownit as the Terminal's ticket does, each venue
 * ticked or not and at its own risk. Previewed at the venue's rounding before anything is sent;
 * nothing leaves without the second click. An alert at the near edge of his entry is one click too.
 */
import { referencesTrade, tradeOrigin, type Origin } from "@shared/call-venues";
import type { CoachTrade } from "@shared/call-sheet-view";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { sheetFeed, useHlSymbols } from "@/lib/terminal";
import { useAddAlert, useHlStatus } from "@/lib/terminal-hl";
import { sendOwnitTicket, useOwnitBridge } from "@/lib/ownit-bridge";
import { VENUE_NAME, readRisk, readTicks, saveRisk, saveTicks, type VenueId } from "@/lib/venues";
import { parseTypedNumber } from "@shared/loose-number";
import { ladder, LADDER_MAX_BITS, LADDER_MAX_RATIO } from "@shared/ladder";
import type { PlanTrade } from "@shared/terminal-levels";
import { fmtMoney } from "@shared/metrics";
import { downColor, upColor } from "@/lib/chart-theme";
import type { ChartLevel } from "./call-chart";
import { keptNumberFormat } from "@shared/kept-format";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));

const SKEW_KEY = "edgeline.callSheet.ladderSkew";
const FIRST_KEY = "edgeline.callSheet.ladderFirst";
const readKept = (key: string, fallback: string) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const keep = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* not kept */
  }
};

/** The value once it has stopped changing for a moment: a slider dragged asks the venue once, not at every step. */
function useSettled<T>(v: T, ms = 250): T {
  const [x, setX] = useState(v);
  const key = JSON.stringify(v);
  useEffect(() => {
    const id = setTimeout(() => setX(v), ms);
    return () => clearTimeout(id);
  }, [key]);
  return x;
}

export interface TicketTrade {
  side: "long" | "short";
  lo: number;
  hi: number;
  stop: number;
  target: number | null;
  /** What it was read from, to tell two apart. */
  from: string;
  origin?: Origin;
}

/** His plan lines that are whole trades (an entry and a stop), then his logged trades not already among them. */
export function ticketTrades(plan: PlanTrade[], logged: Partial<CoachTrade>[], call?: Omit<Origin, "side" | "kind">): TicketTrade[] {
  const sources = logged.flatMap(t => t.id && t.source && t.instrument ? tradeOrigin(t as CoachTrade) ?? [] : []);
  function planOrigin(t: PlanTrade): Origin | undefined {
    if (!call) return;
    const matches = sources.filter(o => o.coach === call.coach && o.instrument === call.instrument && o.side === t.side &&
      (!call.postId || !o.postId || call.postId === o.postId));
    const named = matches.filter(o => referencesTrade(t.line,o.id));
    if (named.length === 1) return named[0];
    const samePost = matches.filter(o => call?.postId && o.postId === call.postId);
    if (!named.length && samePost.length === 1 && plan.filter(p => p.side === t.side).length === 1) {
      // A post can include a different trade on this side. Require the logged entry inside this plan too.
      const entry = logged.find(row=>row.id === samePost[0].id)?.entry;
      if (typeof entry === "number" && entry >= Math.min(...t.prices) && entry <= Math.max(...t.prices)) return samePost[0];
    }
    return { ...call, kind:"call", side:t.side };
  }
  const out: TicketTrade[] = plan
    .filter((t) => t.stop != null)
    .map((t) => ({ side: t.side, lo: Math.min(...t.prices), hi: Math.max(...t.prices), stop: t.stop as number, target: t.targets[0] ?? null, from: t.line, origin: planOrigin(t) }));
  for (const t of logged) {
    if ((t.side !== "long" && t.side !== "short") || typeof t.entry !== "number" || typeof t.stop !== "number") continue;
    if (out.some((x) => x.side === t.side && t.entry as number >= x.lo * 0.999 && (t.entry as number) <= x.hi * 1.001)) continue;
    out.push({ origin: sources.find(o => o.id === t.id), side: t.side, lo: t.entry, hi: t.entry, stop: t.stop, target: typeof t.target === "number" ? t.target : null, from: `${t.status === "open" ? "his open" : "his planned"} ${t.side}` });
  }
  return out;
}

interface LadderPreview {
  coin: string;
  bits: { entry: number; size: number; loss: number }[];
  problems: string[];
  loss: number;
  gain: number | null;
  avg: number | null;
}

/** A price or a risk as typed: "12,5" is twelve and a half, "1,500" fifteen hundred, and "12.5." nothing. */
export const num = (s: string) => {
  const x = parseTypedNumber(s);
  return x != null && x > 0 ? x : null;
};
/** The boxes holding text that is no number, named: an unread target sent as none would be an order without one. */
export const unreadBoxes = (boxes: [name: string, text: string][]) => boxes.filter(([, text]) => text.trim() !== "" && num(text) == null).map(([name]) => `${name} is not a number above 0`);
/** The first entry's share as typed: null for none, NaN for text that is no share, such as "33,333" read as thousands. */
export const shareOf = (text: string) => {
  if (text.trim() === "" || parseTypedNumber(text) === 0) return null;
  const x = num(text);
  return x != null && x <= 100 ? Math.min(95, x) / 100 : NaN;
};
const fmtDigits = keptNumberFormat("en-US", (d) => ({ maximumFractionDigits: d }));
const fmt = (x: number) => fmtDigits(x, x >= 1000 ? 2 : x >= 1 ? 4 : 6);
/** Signed dollars through the shared formatter, so a masked page masks them too. */
const money = (x: number) => fmtMoney(Math.round(x));
const field = "w-full rounded border border-border/60 bg-background px-1.5 py-1 text-right font-mono text-[12px] outline-none focus:border-primary";

/**
 * What a ladder comes to at one risk, previewed at Hyperliquid's rounding (Ownit is sized on the same book). The
 * last preview stays up while the next is read; `current` says whether what is shown is for the plan as it stands.
 */
function useLadderPreview(asked: object | null) {
  const plan = useSettled(asked);
  const q = useQuery<LadderPreview>({
    queryKey: ["/api/terminal/hl/ladder-preview", plan],
    enabled: !!plan,
    retry: false,
    staleTime: 30_000,
    placeholderData: (prev: unknown) => prev as any,
    queryFn: async () => (await apiRequest("POST", "/api/terminal/hl/ladder-preview", plan)).json(),
  });
  return { ...q, current: asked != null && q.isSuccess && !q.isPlaceholderData && JSON.stringify(plan) === JSON.stringify(asked) };
}

type Result = { venue: VenueId; ok: boolean; text: string };
type Sent = { linkWarning?: boolean; sent: unknown[]; of: number; failed: string | null };

/** The ladder sent with a line back per order placed: `onStep` hears "3 of 15" as each goes. */
async function sendLadder(body: object, onStep: (placed: number, of: number) => void): Promise<Sent> {
  const res = await apiRequest("POST", "/api/terminal/hl/ladder-send", { ...body, stream: true });
  const reader = res.body?.getReader();
  if (!reader) return res.json();
  const dec = new TextDecoder();
  let buf = "";
  let last: Sent | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = done ? "" : (lines.pop() ?? "");
    for (const line of done ? lines.concat(buf) : lines) {
      if (!line.trim()) continue;
      const x = JSON.parse(line);
      if (x.done) last = x;
      else if (typeof x.placed === "number") onStep(x.placed, x.of);
    }
    if (done) break;
  }
  if (!last) throw new Error("The answer was cut off: look at the venue for what was placed.");
  return last;
}

export function PlanTicket({ instrument, trades, last, coach, onClose }: { instrument: string; trades: TicketTrade[]; last: number | null; coach: string; onClose: () => void }) {
  const names = useHlSymbols(true);
  const at = sheetFeed(instrument, names.data, !names.isFetched);
  const coin = at?.feed === "hyperliquid" ? at.symbol : null;
  const status = useHlStatus();
  const accounts = (status.data?.accounts ?? []).filter((a) => a.canTrade);
  const [account, setAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!account && accounts[0]) setAccount(accounts[0].name);
  }, [account, accounts]);
  const bridge = useOwnitBridge();

  const [pick, setPick] = useState(0);
  const t = trades[Math.min(pick, trades.length - 1)];
  const [lo, setLo] = useState("");
  const [hi, setHi] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    if (!t) return;
    setLo(String(t.lo));
    setHi(String(t.hi));
    setStop(String(t.stop));
    setTarget(t.target != null ? String(t.target) : "");
  }, [t?.from, t?.lo, t?.hi, t?.stop, t?.target]);
  // The Terminal's ticket's venues and risks: the same ones, ticked and set in either place.
  const [ticks, setTicks] = useState(readTicks);
  const tick = (v: VenueId, on: boolean) =>
    setTicks((x) => {
      const next = { ...x, [v]: on };
      saveTicks(next);
      return next;
    });
  const [risks, setRisks] = useState<Record<VenueId, string>>(() => ({ hl: readRisk("hl"), ownit: readRisk("ownit") }));
  const setRiskOf = (v: VenueId, r: string) => {
    setRisks((x) => ({ ...x, [v]: r }));
    if (num(r)) saveRisk(v, r);
  };
  const zone = num(lo) != null && num(hi) != null && num(lo) !== num(hi);
  const [bits, setBits] = useState(3);
  // How much bigger the best bit is than the first spread one (1 is equal), and the first bit's share of the whole.
  const [skew, setSkew] = useState(() => {
    const x = Number(readKept(SKEW_KEY, "1"));
    return Number.isFinite(x) && x >= 1 && x <= LADDER_MAX_RATIO ? x : 1;
  });
  const [firstPct, setFirstPct] = useState(() => readKept(FIRST_KEY, ""));
  const firstShare = shareOf(firstPct) || null;
  const n = zone ? bits : 1;
  const base = t && coin && num(lo) && num(stop) ? { coin, long: t.side === "long", lo: num(lo)!, hi: num(hi) ?? num(lo)!, stop: num(stop)!, target: num(target), bits: n, mode: skew > 1 ? ("skewed" as const) : ("equal" as const), ratio: skew, first: n > 1 ? firstShare : null } : null;
  const can: Record<VenueId, boolean> = { hl: accounts.length > 0, ownit: !!bridge };
  const why: Record<VenueId, string> = {
    hl: status.isLoading ? "" : "no account with a trading key",
    ownit: "the Trade Ticket add-on is not on this page",
  };
  const on = (v: VenueId) => ticks[v] && can[v];
  // Ownit is sized on the same book; the account only names one for the preview.
  const hlQ = useLadderPreview(base && can.hl && account && num(risks.hl) ? { ...base, account, risk: num(risks.hl)! } : null);
  const owQ = useLadderPreview(base && num(risks.ownit) ? { ...base, account: account ?? "ownit", risk: num(risks.ownit)! } : null);
  // The shape at once, while the controls move: the venues' rounded sizes follow.
  const local = useMemo(() => (base ? ladder({ ...base, risk: 1 }) : null), [JSON.stringify(base)]);
  const pv: Record<VenueId, LadderPreview | undefined> = { hl: hlQ.data, ownit: owQ.data };
  const current: Record<VenueId, boolean> = { hl: hlQ.current, ownit: owQ.current };
  const problemsOf = (v: VenueId): string[] => {
    const p = pv[v];
    if (!p) return [];
    // Hyperliquid's cap is not Ownit's; Ownit's form needs a target.
    return v === "hl" ? p.problems : [...p.problems.filter((x) => !/cap/.test(x)), ...(base && base.target == null ? ["Ownit needs a target"] : [])];
  };
  const going = (["hl", "ownit"] as const).filter((v) => on(v) && num(risks[v]) && pv[v]);
  const unread = unreadBoxes([
    ["Entry from", lo],
    ["Entry to", hi],
    ["Stop", stop],
    ["Target", target],
    ...(["hl", "ownit"] as const).filter(on).map((v): [string, string] => [`${VENUE_NAME[v]} risk`, risks[v]]),
  ]);
  if (zone && bits > 1 && Number.isNaN(shareOf(firstPct))) unread.push("1st is not a share of 100%");
  const problems = Array.from(new Set([...unread, ...going.flatMap(problemsOf)]));
  const ready = going.length > 0 && !problems.length && going.every((v) => current[v]) && !hlQ.isFetching && !owQ.isFetching;
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [JSON.stringify(base), risks.hl, risks.ownit, ticks.hl, ticks.ownit, pick, account, JSON.stringify(t?.origin)]);

  const [sending, setSending] = useState(false);
  const [linkWarnings, setLinkWarnings] = useState<string[]>([]);
  const [results, setResults] = useState<Result[] | null>(null);
  const [progress, setProgress] = useState<{ venue: VenueId; placed: number; of: number } | null>(null);
  /** One venue after the other, every answer kept; one failing does not stop the next. */
  const sendAll = async () => {
    if (!base || sending) return;
    setSending(true);
    setLinkWarnings([]);
    const warnings: string[] = [];
    const out: Result[] = [];
    for (const v of going) {
      const p = pv[v]!;
      let submitted = 0;
      try {
        if (v === "hl") {
          setProgress({ venue: v, placed: 0, of: p.bits.length });
          const r = await sendLadder({ ...base, origin: t.origin, account, risk: num(risks.hl), confirm: true }, (placed, of) => setProgress({ venue: v, placed, of }));
          out.push({ venue: v, ok: !r.failed, text: r.failed ? `${r.sent.length} of ${r.of} placed, then: ${r.failed}` : `${r.of} placed` });
          if (r.linkWarning) warnings.push("Hyperliquid link incomplete. Check the venue before retrying.");
        } else {
          let done = 0;
          let failed: string | null = null;
          let formOnly = false;
          setProgress({ venue: v, placed: 0, of: p.bits.length });
          for (const b of p.bits) {
            const res = await sendOwnitTicket({ symbol: coin!, isLong: base.long, entry: String(b.entry), tp: String(base.target), sl: String(base.stop), size: String(b.size) });
            if (!res.ok) {
              failed = res.text;
              break;
            }
            if (res.submitted === true) submitted++;
            formOnly = formOnly || res.submitted !== true;
            done++;
            setProgress({ venue: v, placed: done, of: p.bits.length });
          }
          out.push({ venue: v, ok: !failed, text: failed ? `${submitted} submitted, then: ${failed}` : formOnly ? `${submitted} submitted · check the remaining forms in Ownit` : `${done} submitted` });
        }
      } catch (err: any) {
        out.push({ venue: v, ok: false, text: String(err?.message ?? err).replace(/^\d+:\s*/, "").slice(0, 200) });
      }
      // A bridge timeout after earlier acknowledgments must not lose those receipts.
      if (v === "ownit" && submitted && t.origin) {
        try {
          await apiRequest("POST", "/api/call-sheet/venue-links", {origin:t.origin,receipt:{kind:"ownit",submitted,total:p.bits.length}});
        } catch {
          warnings.push("Ownit submission acknowledged. Call link unavailable.");
        }
      }
    }
    void queryClient.invalidateQueries({queryKey:["/api/call-sheet/venue-links"]});
    setSending(false);
    setProgress(null);
    setArmed(false);
    setLinkWarnings(warnings);
    setResults(out);
    void queryClient.invalidateQueries({ queryKey: ["/api/trades"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/terminal/log"] });
  };
  const alert = useAddAlert();
  // The edge price reaches first: the near end of his zone.
  const edge = useMemo(() => {
    const a = num(lo);
    const b = num(hi) ?? a;
    if (a == null || b == null || last == null) return null;
    return Math.abs(a - last) < Math.abs(b - last) ? a : b;
  }, [lo, hi, last]);
  const shown = going.length ? going : (["hl"] as VenueId[]);
  // Reward to risk from the average entry, at once as the controls move.
  const r = local?.avg != null && base?.target != null ? Math.abs(base.target - local.avg) / Math.abs(local.avg - base.stop) : null;
  const long = t?.side === "long";
  const where = going.map((v) => VENUE_NAME[v]).join(" + ");
  // The orders as they would rest: each limit, the stop, the target and the average entry, drawn as the controls move.
  const plotted = useMemo<ChartLevel[]>(() => {
    if (!base || !local?.bits.length) return [];
    const out: ChartLevel[] = local.bits.map((b, i) => ({ price: b.entry, title: local.bits.length > 1 ? `${i + 1}` : "entry", color: "#9ca3af", fade: 0.9 }));
    if (local.bits.length > 1 && local.avg != null) out.push({ price: local.avg, title: "avg", color: "#e5e7eb", keep: true, strong: true });
    if (local.bits.length === 1) out[0] = { ...out[0], keep: true, color: "#e5e7eb" };
    out.push({ price: base.stop, title: "stop", color: downColor(), keep: true });
    if (base.target != null) out.push({ price: base.target, title: "target", color: upColor(), keep: true });
    return out;
  }, [JSON.stringify(base), local]);

  if (!trades.length) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-primary/40 bg-secondary/20 p-2.5 text-xs" data-testid={`plan-ticket-${instrument}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {trades.map((x, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setPick(i)}
            aria-pressed={i === pick}
            title={x.from}
            className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${i === pick ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            <span className={x.side === "long" ? "text-bull" : "text-bear"}>{x.side === "long" ? "▲" : "▼"}</span> {x.lo === x.hi ? fmt(x.lo) : `${fmt(x.lo)}–${fmt(x.hi)}`}
          </button>
        ))}
        <button type="button" onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground" aria-label="Close" data-testid="button-plan-ticket-close">
          ×
        </button>
      </div>
      {!coin ? (
        <p className="text-muted-foreground">{names.isLoading ? "Reading Hyperliquid's markets…" : `${instrument} is not traded on Hyperliquid here.`}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <label className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">Entry from</span>
              <input className={field} value={lo} onChange={(e) => setLo(e.target.value)} inputMode="decimal" data-testid="input-ticket-lo" />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">to</span>
              <input className={field} value={hi} onChange={(e) => setHi(e.target.value)} inputMode="decimal" data-testid="input-ticket-hi" />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-bear">Stop</span>
              <input className={field} value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" data-testid="input-ticket-stop" />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-bull">Target</span>
              <input className={field} value={target} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" data-testid="input-ticket-target" />
            </label>
          </div>
          {zone && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Entries</span>
                <input type="range" min={1} max={LADDER_MAX_BITS} value={bits} onChange={(e) => setBits(Number(e.target.value))} className="w-28 accent-primary" data-testid="input-ticket-bits" />
                <b className="w-4 font-mono">{bits}</b>
              </span>
              <span className="flex items-center gap-1.5" title="How much bigger the best entry is than the first: ×1 is equal">
                <span className="text-muted-foreground">Skew</span>
                <input
                  type="range"
                  min={1}
                  max={LADDER_MAX_RATIO}
                  step={0.25}
                  value={skew}
                  onChange={(e) => {
                    setSkew(Number(e.target.value));
                    keep(SKEW_KEY, e.target.value);
                  }}
                  className="w-24 accent-primary"
                  data-testid="input-ticket-skew"
                />
                <b className="w-10 font-mono">×{skew % 1 ? skew.toFixed(2).replace(/0$/, "") : skew}</b>
              </span>
              {bits > 1 && (
                <label className="flex items-center gap-1.5" title="The first entry's share of the whole position, so a tag of the zone still fills that much">
                  <span className="text-muted-foreground">1st</span>
                  <input
                    className={`${field} w-12`}
                    value={firstPct}
                    placeholder="—"
                    onChange={(e) => {
                      setFirstPct(e.target.value);
                      keep(FIRST_KEY, e.target.value);
                    }}
                    inputMode="decimal"
                    data-testid="input-ticket-first"
                  />
                  <span className="text-muted-foreground">%</span>
                </label>
              )}
            </div>
          )}
          {/* One line per venue: ticked, its own risk, what it loses and makes. */}
          <div className="flex flex-col gap-1">
            {(["hl", "ownit"] as const).map((v) => {
              const p = pv[v];
              return (
                <div key={v} className={`flex flex-wrap items-center gap-2 ${can[v] ? "" : "opacity-50"}`} data-testid={`ticket-venue-${v}`}>
                  <label className="flex w-28 items-center gap-1.5">
                    <input type="checkbox" checked={on(v)} disabled={!can[v]} onChange={(e) => tick(v, e.target.checked)} className="accent-primary" data-testid={`check-ticket-${v}`} />
                    <span className="font-medium">{VENUE_NAME[v]}</span>
                  </label>
                  <span className="flex items-center gap-1">
                    <span className="text-muted-foreground">$</span>
                    <input className={`${field} w-20`} value={risks[v]} onChange={(e) => setRiskOf(v, e.target.value)} inputMode="decimal" disabled={!can[v]} data-testid={`input-ticket-risk-${v}`} />
                  </span>
                  {!can[v] ? (
                    <span className="text-muted-foreground">{why[v]}</span>
                  ) : (
                    p && num(risks[v]) && (
                      <span className={`flex gap-2 font-mono tabular-nums ${(v === "hl" ? hlQ : owQ).isFetching ? "opacity-60" : ""}`}>
                        <span className="text-bear">{money(-p.loss)}</span>
                        {p.gain != null && <span className="text-bull">{money(p.gain)}</span>}
                      </span>
                    )
                  )}
                  {v === "hl" && accounts.length > 1 && (
                    <select value={account ?? ""} onChange={(e) => setAccount(e.target.value)} className="rounded border border-border bg-background px-1 py-0.5 text-[11px]" data-testid="select-ticket-account">
                      {accounts.map((a) => (
                        <option key={a.name}>{a.name}</option>
                      ))}
                    </select>
                  )}
                  {v === "ownit" && bridge && !bridge.submit && <span className="text-muted-foreground">form only</span>}
                </div>
              );
            })}
          </div>
          {local && local.bits.length > 0 && (
            <div className="flex flex-col gap-0.5 font-mono tabular-nums" data-testid="ticket-bits">
              {shown.length > 1 && (
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span className="w-20" />
                  <span className="w-24" />
                  {shown.map((v) => (
                    <span key={v} className="w-16 text-right">
                      {VENUE_NAME[v]}
                    </span>
                  ))}
                </div>
              )}
              {(() => {
                const most = Math.max(...local.bits.map((b) => b.size));
                const total = local.bits.reduce((a, b) => a + b.size, 0);
                // The average entry, as a row where it falls among the entries.
                const avg = local.avg;
                const at = avg == null ? -1 : local.bits.filter((b) => Math.abs(b.entry - local.bits[0].entry) <= Math.abs(avg - local.bits[0].entry) + 1e-12).length;
                const avgRow =
                  avg != null && local.bits.length > 1 ? (
                    <div key="avg" className="flex items-center gap-2 text-primary" data-testid="ticket-avg">
                      <span className="w-20 text-right font-semibold">{fmt(avg)}</span>
                      <span className="w-24 border-t border-dashed border-primary/70" />
                      <span className="text-[10px]">avg</span>
                    </div>
                  ) : null;
                const rows = local.bits.map((b, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-20 text-right">{fmt(b.entry)}</span>
                    <span className="w-24">
                      <span className="block h-1.5 rounded-sm bg-primary/60" style={{ width: `${Math.max(4, (b.size / most) * 96)}px` }} />
                    </span>
                    {shown.length < 2 && <span className="w-8 text-right text-[10px] text-muted-foreground">{Math.round((b.size / total) * 100)}%</span>}
                    {shown.map((v) => (
                      <span key={v} className="w-16 text-right text-muted-foreground">
                        {num(risks[v]) && pv[v]?.bits.length === local.bits.length ? fmt(pv[v]!.bits[i].size) : "—"}
                      </span>
                    ))}
                  </div>
                ));
                if (avgRow) rows.splice(at, 0, avgRow);
                return rows;
              })()}
              <div className="flex flex-wrap items-center gap-x-3 border-t border-border/50 pt-1">
                {local.bits.length === 1 && local.avg != null && <span>avg {fmt(local.avg)}</span>}
                {r != null && <b>{r.toFixed(1)}R</b>}
              </div>
            </div>
          )}
          {problems.length > 0 && <p className="text-bear">{problems.join("; ")}</p>}
          {(hlQ.isError || owQ.isError) && <p className="text-bear">{String(((hlQ.error ?? owQ.error) as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {armed ? (
              <>
                <button type="button" disabled={sending || !ready} onClick={() => void sendAll()} className="rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-ticket-confirm">
                  {sending ? (progress ? `${VENUE_NAME[progress.venue]}: ${progress.placed} of ${progress.of} placed…` : "Placing…") : `Confirm ${n} ${long ? "long" : "short"} ${n === 1 ? "limit" : "limits"} on ${where}`}
                </button>
                <button type="button" onClick={() => setArmed(false)} className="text-muted-foreground hover:text-foreground">
                  Back
                </button>
              </>
            ) : (
              <button type="button" disabled={!ready} onClick={() => setArmed(true)} className="rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-40" data-testid="button-ticket-place">
                Place {n === 1 ? "order" : `${n} orders`}
                {going.length > 1 ? " on both" : ""}
              </button>
            )}
            <button
              type="button"
              disabled={edge == null || alert.isPending}
              onClick={() => edge != null && last != null && alert.mutate({ coin, price: edge, last, text: `${coach} ${t.side} ${zone ? `zone ${fmt(num(lo)!)}–${fmt(num(hi)!)}` : `at ${fmt(edge)}`}` })}
              className="rounded border border-border px-2 py-1 text-[12px] font-medium text-primary hover:bg-secondary disabled:opacity-40"
              title={edge != null ? `Telegram when ${coin} reaches ${fmt(edge)}` : "No price to set it against"}
              data-testid="button-ticket-alert"
            >
              {alert.isSuccess ? `Alert set at ${fmt(edge ?? 0)}` : `Alert at ${edge != null ? fmt(edge) : "entry"}`}
            </button>
          </div>
          {results && (
            <div className="flex flex-col gap-0.5" data-testid="ticket-sent">
              {results.map((x) => (
                <p key={x.venue} className={x.ok ? "text-bull" : "text-bear"}>
                  {VENUE_NAME[x.venue]}: {x.text}
                </p>
              ))}
            </div>
          )}
          {linkWarnings.map(w=><p key={w} role="status" className="text-muted-foreground">{w}</p>)}
          {alert.isError && <p className="text-bear">{String((alert.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
          {plotted.length > 0 && (
            <Suspense fallback={<div style={{ height: 360 }} className="animate-pulse rounded-md bg-secondary/30" />}>
              <TradeTerminalChart symbol={instrument} levels={plotted} height={360} testId="chart-plan-ticket" />
            </Suspense>
          )}
        </>
      )}
    </div>
  );
}
