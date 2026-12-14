/**
 * A coach's trade, taken from where it was read: his entry (a price, or a zone to spread entries across), his stop
 * and target, and how the bits are sized; sent to Hyperliquid and Ownit as the Terminal's ticket does, each venue
 * ticked or not and at its own risk. Previewed at the venue's rounding before anything is sent;
 * nothing leaves without the second click. An alert at the near edge of his entry is one click too.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { sheetFeed, useHlSymbols } from "@/lib/terminal";
import { useAddAlert, useHlStatus } from "@/lib/terminal-hl";
import { sendOwnitTicket, useOwnitBridge } from "@/lib/ownit-bridge";
import { VENUE_NAME, readRisk, readTicks, saveRisk, saveTicks, type VenueId } from "@/lib/venues";
import { LADDER_MAX_BITS, type LadderMode } from "@shared/ladder";
import type { PlanTrade } from "@shared/terminal-levels";
import { fmtMoney } from "@shared/metrics";

const MODE_KEY = "edgeline.callSheet.ladderMode";

export interface TicketTrade {
  side: "long" | "short";
  lo: number;
  hi: number;
  stop: number;
  target: number | null;
  /** What it was read from, to tell two apart. */
  from: string;
}

/** His plan lines that are whole trades (an entry and a stop), then his logged trades not already among them. */
export function ticketTrades(plan: PlanTrade[], logged: { side?: string; entry?: unknown; stop?: unknown; target?: unknown; status?: string }[]): TicketTrade[] {
  const out: TicketTrade[] = plan
    .filter((t) => t.stop != null)
    .map((t) => ({ side: t.side, lo: Math.min(...t.prices), hi: Math.max(...t.prices), stop: t.stop as number, target: t.targets[0] ?? null, from: t.line }));
  for (const t of logged) {
    if ((t.side !== "long" && t.side !== "short") || typeof t.entry !== "number" || typeof t.stop !== "number") continue;
    if (out.some((x) => x.side === t.side && t.entry as number >= x.lo * 0.999 && (t.entry as number) <= x.hi * 1.001)) continue;
    out.push({ side: t.side, lo: t.entry, hi: t.entry, stop: t.stop, target: typeof t.target === "number" ? t.target : null, from: `${t.status === "open" ? "his open" : "his planned"} ${t.side}` });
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

const num = (s: string) => {
  const x = Number(s.replace(/,/g, "").trim());
  return Number.isFinite(x) && x > 0 ? x : null;
};
const fmt = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: x >= 1000 ? 2 : x >= 1 ? 4 : 6 });
/** Signed dollars through the shared formatter, so a masked page masks them too. */
const money = (x: number) => fmtMoney(Math.round(x));
const field = "w-full rounded border border-border/60 bg-background px-1.5 py-1 text-right font-mono text-[12px] outline-none focus:border-primary";

/** What a ladder comes to at one risk, previewed at Hyperliquid's rounding (Ownit is sized on the same book). */
function useLadderPreview(plan: object | null) {
  return useQuery<LadderPreview>({
    queryKey: ["/api/terminal/hl/ladder-preview", plan],
    enabled: !!plan,
    retry: false,
    staleTime: 30_000,
    placeholderData: (prev: unknown) => prev as any,
    queryFn: async () => (await apiRequest("POST", "/api/terminal/hl/ladder-preview", plan)).json(),
  });
}

type Result = { venue: VenueId; ok: boolean; text: string };

export function PlanTicket({ instrument, trades, last, coach, onClose }: { instrument: string; trades: TicketTrade[]; last: number | null; coach: string; onClose: () => void }) {
  const names = useHlSymbols(true);
  const at = sheetFeed(instrument, names.data, names.isLoading);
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
  const [mode, setMode] = useState<LadderMode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === "skewed" ? "skewed" : "equal";
    } catch {
      return "equal";
    }
  });
  const n = zone ? bits : 1;
  const base = t && coin && num(lo) && num(stop) ? { coin, long: t.side === "long", lo: num(lo)!, hi: num(hi) ?? num(lo)!, stop: num(stop)!, target: num(target), bits: n, mode } : null;
  const can: Record<VenueId, boolean> = { hl: accounts.length > 0, ownit: !!bridge };
  const why: Record<VenueId, string> = {
    hl: status.isLoading ? "" : "no account with a trading key",
    ownit: "the Trade Ticket add-on is not on this page",
  };
  const on = (v: VenueId) => ticks[v] && can[v];
  // Ownit is sized on the same book; the account only names one for the preview.
  const hlQ = useLadderPreview(base && can.hl && account && num(risks.hl) ? { ...base, account, risk: num(risks.hl)! } : null);
  const owQ = useLadderPreview(base && num(risks.ownit) ? { ...base, account: account ?? "ownit", risk: num(risks.ownit)! } : null);
  const pv: Record<VenueId, LadderPreview | undefined> = { hl: hlQ.data, ownit: owQ.data };
  const problemsOf = (v: VenueId): string[] => {
    const p = pv[v];
    if (!p) return [];
    // Hyperliquid's cap is not Ownit's; Ownit's form needs a target.
    return v === "hl" ? p.problems : [...p.problems.filter((x) => !/cap/.test(x)), ...(base && base.target == null ? ["Ownit needs a target"] : [])];
  };
  const going = (["hl", "ownit"] as const).filter((v) => on(v) && pv[v]);
  const problems = Array.from(new Set(going.flatMap(problemsOf)));
  const ready = going.length > 0 && !problems.length && !hlQ.isFetching && !owQ.isFetching;
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [JSON.stringify(base), risks.hl, risks.ownit, ticks.hl, ticks.ownit]);

  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  /** One venue after the other, every answer kept; one failing does not stop the next. */
  const sendAll = async () => {
    if (!base || sending) return;
    setSending(true);
    const out: Result[] = [];
    for (const v of going) {
      const p = pv[v]!;
      try {
        if (v === "hl") {
          const r = (await (await apiRequest("POST", "/api/terminal/hl/ladder-send", { ...base, account, risk: num(risks.hl), confirm: true })).json()) as { sent: unknown[]; of: number; failed: string | null };
          out.push({ venue: v, ok: !r.failed, text: r.failed ? `${r.sent.length} of ${r.of} placed, then: ${r.failed}` : `${r.of} placed` });
        } else {
          let done = 0;
          let failed: string | null = null;
          let formOnly = false;
          for (const b of p.bits) {
            const res = await sendOwnitTicket({ symbol: coin!, isLong: base.long, entry: String(b.entry), tp: String(base.target), sl: String(base.stop), size: String(b.size) });
            if (!res.ok) {
              failed = res.text;
              break;
            }
            formOnly = formOnly || !res.submitted;
            done++;
          }
          out.push({ venue: v, ok: !failed, text: failed ? `${done} of ${p.bits.length} placed, then: ${failed}` : formOnly ? `${done} filled in: press Ownit's button` : `${done} placed` });
        }
      } catch (err: any) {
        out.push({ venue: v, ok: false, text: String(err?.message ?? err).replace(/^\d+:\s*/, "").slice(0, 200) });
      }
    }
    setSending(false);
    setArmed(false);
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
  const lead = pv[shown[0]];
  const r = lead && lead.gain != null && lead.loss > 0 ? lead.gain / lead.loss : null;
  const long = t?.side === "long";
  const where = going.map((v) => VENUE_NAME[v]).join(" + ");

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
              <span className="flex overflow-hidden rounded border border-border">
                {(["equal", "skewed"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setMode(m);
                      try {
                        localStorage.setItem(MODE_KEY, m);
                      } catch {
                        /* not kept */
                      }
                    }}
                    aria-pressed={mode === m}
                    title={m === "equal" ? "The same size at every price" : "More size at the better price, nearer the stop"}
                    className={`px-2 py-0.5 text-[11px] font-medium ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    data-testid={`button-ticket-${m}`}
                  >
                    {m === "equal" ? "Equal" : "Skewed"}
                  </button>
                ))}
              </span>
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
                    p && (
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
          {lead && lead.bits.length > 0 && (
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
                const most = Math.max(...lead.bits.map((b) => b.size));
                return lead.bits.map((b, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-20 text-right">{fmt(b.entry)}</span>
                    <span className="w-24">
                      <span className="block h-1.5 rounded-sm bg-primary/60" style={{ width: `${Math.max(4, (b.size / most) * 96)}px` }} />
                    </span>
                    {shown.map((v) => (
                      <span key={v} className="w-16 text-right text-muted-foreground">
                        {pv[v]?.bits[i] ? fmt(pv[v]!.bits[i].size) : "—"}
                      </span>
                    ))}
                  </div>
                ));
              })()}
              <div className="flex flex-wrap items-center gap-x-3 border-t border-border/50 pt-1">
                {lead.avg != null && <span>avg {fmt(lead.avg)}</span>}
                {r != null && <b>{r.toFixed(1)}R</b>}
              </div>
            </div>
          )}
          {problems.length > 0 && <p className="text-bear">{problems.join("; ")}</p>}
          {(hlQ.isError || owQ.isError) && <p className="text-bear">{String(((hlQ.error ?? owQ.error) as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {armed ? (
              <>
                <button type="button" disabled={sending} onClick={() => void sendAll()} className="rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-ticket-confirm">
                  {sending ? "Placing…" : `Confirm ${n} ${long ? "long" : "short"} ${n === 1 ? "limit" : "limits"} on ${where}`}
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
          {alert.isError && <p className="text-bear">{String((alert.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
        </>
      )}
    </div>
  );
}
