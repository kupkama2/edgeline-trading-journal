/**
 * A coach's trade, taken from where it was read: his entry (a price, or a zone to spread entries across), his stop
 * and target, a total risk, and how the bits are sized. Previewed at the venue's rounding before anything is sent;
 * nothing leaves without the second click. An alert at the near edge of his entry is one click too.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { sheetFeed, useHlSymbols } from "@/lib/terminal";
import { useAddAlert, useHlStatus } from "@/lib/terminal-hl";
import { LADDER_MAX_BITS, type LadderMode } from "@shared/ladder";
import type { PlanTrade } from "@shared/terminal-levels";
import { fmtMoney } from "@shared/metrics";

/** The same risk the Terminal's ticket starts from. */
const RISK_KEY = "edgeline.terminal.hl-risk.v1";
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
  const [risk, setRisk] = useState(() => {
    try {
      return localStorage.getItem(RISK_KEY) ?? "100";
    } catch {
      return "100";
    }
  });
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
  const plan =
    t && coin && account && num(lo) && num(stop) && num(risk)
      ? { account, coin, long: t.side === "long", lo: num(lo)!, hi: num(hi) ?? num(lo)!, stop: num(stop)!, target: num(target), bits: n, mode, risk: num(risk)! }
      : null;
  const preview = useQuery<LadderPreview>({
    queryKey: ["/api/terminal/hl/ladder-preview", plan],
    enabled: !!plan,
    retry: false,
    staleTime: 30_000,
    placeholderData: (prev: unknown) => prev as any,
    queryFn: async () => (await apiRequest("POST", "/api/terminal/hl/ladder-preview", plan)).json(),
  });
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [JSON.stringify(plan)]);
  const send = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/terminal/hl/ladder-send", { ...plan, confirm: true })).json() as Promise<{ sent: unknown[]; of: number; failed: string | null }>,
    onSuccess: () => {
      setArmed(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/trades"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/terminal/log"] });
    },
  });
  const alert = useAddAlert();
  // The edge price reaches first: the near end of his zone.
  const edge = useMemo(() => {
    const a = num(lo);
    const b = num(hi) ?? a;
    if (a == null || b == null || last == null) return null;
    return Math.abs(a - last) < Math.abs(b - last) ? a : b;
  }, [lo, hi, last]);
  const p = preview.data;
  const ok = !!p && !p.problems.length && !preview.isPlaceholderData;
  const r = p && p.gain != null && p.loss > 0 ? p.gain / p.loss : null;
  const long = t?.side === "long";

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
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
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
            <label className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">Risk $</span>
              <input
                className={field}
                value={risk}
                onChange={(e) => {
                  setRisk(e.target.value);
                  try {
                    if (num(e.target.value)) localStorage.setItem(RISK_KEY, e.target.value);
                  } catch {
                    /* not kept */
                  }
                }}
                inputMode="decimal"
                data-testid="input-ticket-risk"
              />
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
          {p && (
            <div className={`flex flex-col gap-1 ${preview.isFetching ? "opacity-60" : ""}`}>
              {p.bits.length > 0 && (
                <div className="flex flex-col gap-0.5 font-mono tabular-nums" data-testid="ticket-bits">
                  {(() => {
                    const most = Math.max(...p.bits.map((b) => b.size));
                    return p.bits.map((b, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="w-20 text-right">{fmt(b.entry)}</span>
                        <span className="h-1.5 rounded-sm bg-primary/60" style={{ width: `${Math.max(4, (b.size / most) * 96)}px` }} />
                        <span className="text-muted-foreground">{fmt(b.size)}</span>
                        <span className="ml-auto text-bear">{money(-b.loss)}</span>
                      </div>
                    ));
                  })()}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 border-t border-border/50 pt-1 font-mono tabular-nums">
                {p.avg != null && <span>avg {fmt(p.avg)}</span>}
                <span className="text-bear">{money(-p.loss)}</span>
                {p.gain != null && <span className="text-bull">{money(p.gain)}</span>}
                {r != null && <b>{r.toFixed(1)}R</b>}
              </div>
              {p.problems.length > 0 && <p className="text-bear">{p.problems.join("; ")}</p>}
            </div>
          )}
          {preview.isError && <p className="text-bear">{String((preview.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {accounts.length > 1 && (
              <select value={account ?? ""} onChange={(e) => setAccount(e.target.value)} className="rounded border border-border bg-background px-1 py-0.5 text-[11px]" data-testid="select-ticket-account">
                {accounts.map((a) => (
                  <option key={a.name}>{a.name}</option>
                ))}
              </select>
            )}
            {!accounts.length && !status.isLoading && <span className="text-muted-foreground">No Hyperliquid account can trade here.</span>}
            {armed ? (
              <>
                <button type="button" disabled={send.isPending} onClick={() => send.mutate()} className="rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-ticket-confirm">
                  {send.isPending ? "Placing…" : `Confirm ${n} ${long ? "long" : "short"} ${n === 1 ? "limit" : "limits"} on ${coin} · ${money(-(p?.loss ?? 0))}`}
                </button>
                <button type="button" onClick={() => setArmed(false)} className="text-muted-foreground hover:text-foreground">
                  Back
                </button>
              </>
            ) : (
              <button type="button" disabled={!ok || !accounts.length} onClick={() => setArmed(true)} className="rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-40" data-testid="button-ticket-place">
                Place {n === 1 ? "order" : `${n} orders`}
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
          {send.data && (
            <p className={send.data.failed ? "text-bear" : "text-bull"} data-testid="ticket-sent">
              {send.data.failed ? `${send.data.sent.length} of ${send.data.of} placed, then: ${send.data.failed}` : `${send.data.of} ${send.data.of === 1 ? "order" : "orders"} placed.`}
            </p>
          )}
          {send.isError && <p className="text-bear">{String((send.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
          {alert.isError && <p className="text-bear">{String((alert.error as Error)?.message ?? "").replace(/^\d+:\s*/, "")}</p>}
        </>
      )}
    </div>
  );
}
