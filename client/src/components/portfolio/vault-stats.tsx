import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import type { Sample, VaultEvent, VaultStats } from "@shared/vault-stats";

/**
 * How each vault held has performed, from its own published history: the
 * risk-adjusted figures, a dollar in the vault against a dollar in BTC, and
 * what it did in the market's worst stretches. The history comes a point a
 * week or a fortnight, and the card says so: a crash that lasted a day is
 * seen here as the period it fell in.
 */
interface Body {
  address: string;
  name: string;
  at: string;
  stats: VaultStats | null;
  events: VaultEvent[];
  index: Sample[];
  btcIndex: Sample[];
}

const pct = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const plain = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
const ratio = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? "—" : x.toFixed(2));
const day = (t: number) => new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "2-digit" });
const tone = (x: number | null | undefined) => (x == null ? "text-muted-foreground" : x >= 0 ? "text-emerald-400" : "text-red-400");

function Tile({ label, value, sub, cls = "", title }: { label: string; value: string; sub?: string; cls?: string; title?: string }) {
  return (
    <div className="rounded-md bg-secondary/40 px-2.5 py-2" title={title}>
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`font-mono text-base font-semibold leading-tight ${cls}`}>{value}</p>
      {sub && <p className="text-[10px] leading-snug text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** A dollar in the vault and a dollar in BTC from the same day, on one scale. */
function IndexChart({ vault, btc }: { vault: Sample[]; btc: Sample[] }) {
  if (vault.length < 2) return null;
  const W = 600;
  const H = 150;
  const all = [...vault, ...btc];
  const t0 = vault[0].t;
  const t1 = vault[vault.length - 1].t;
  // Growth is multiplicative: on a log scale a steady vault is a straight line, and a doubling is the same height anywhere.
  const lo = Math.log(Math.min(...all.map((p) => p.value)));
  const hi = Math.log(Math.max(...all.map((p) => p.value)));
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => H - 6 - ((Math.log(v) - lo) / (hi - lo || 1)) * (H - 14);
  const path = (pts: Sample[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const last = (pts: Sample[]) => pts[pts.length - 1]?.value ?? null;
  return (
    <div>
      <p className="mb-1 flex flex-wrap gap-x-4 font-mono text-[11px]">
        <span className="text-emerald-400">— $1 in the vault → ${last(vault)!.toFixed(2)}</span>
        {btc.length > 1 && <span className="text-amber-400">— $1 in BTC → ${last(btc)!.toFixed(2)}</span>}
        <span className="text-muted-foreground">
          {day(t0)} to {day(t1)} · log scale
        </span>
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full" preserveAspectRatio="none" role="img" aria-label="A dollar in the vault against a dollar in BTC">
        <line x1="0" x2={W} y1={y(1)} y2={y(1)} stroke="#64748b" strokeWidth="1" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        {btc.length > 1 && <path d={path(btc)} fill="none" stroke="#fbbf24" strokeWidth="1.25" opacity="0.85" vectorEffect="non-scaling-stroke" />}
        <path d={path(vault)} fill="none" stroke="#34d399" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

const KIND: Record<VaultEvent["kind"], string> = { named: "The days the market broke", "btc-period": "BTC's five worst periods", "btc-drawdown": "BTC's falls of a fifth or more" };

function VaultPerformance({ address, name, open: startOpen }: { address: string; name: string; open: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const q = useQuery<Body>({
    queryKey: ["/api/portfolio/vault-stats", address],
    queryFn: async () => {
      const r = await fetch(`/api/portfolio/vault-stats?address=${address}`, { credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? String(r.status));
      return r.json();
    },
    enabled: open,
    staleTime: 60 * 60_000,
    retry: false,
  });
  const s = q.data?.stats ?? null;
  const dd = s?.drawdown ?? null;
  return (
    <Card className="border-card-border bg-card p-3 sm:p-4" data-testid={`vault-stats-${address}`}>
      <button type="button" className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-0.5 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid={`vault-stats-toggle-${address}`}>
        <span className="text-sm font-semibold">{name}</span>
        <span className="text-[11px] text-muted-foreground">performance and risk</span>
        {s && (
          <span className="ml-auto font-mono text-[11px] text-muted-foreground">
            Sharpe <span className="text-foreground">{ratio(s.sharpe)}</span> · max drawdown <span className="text-red-400">{plain(dd?.depth)}</span> · BTC corr <span className="text-foreground">{ratio(s.corr)}</span>
          </span>
        )}
        <span className="text-[11px] text-muted-foreground">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {q.isLoading && <p className="py-3 text-xs text-muted-foreground">Reading the vault's history…</p>}
          {q.isError && <p className="py-1 text-xs text-amber-500">{String((q.error as Error)?.message ?? "The vault's history could not be read.")}</p>}
          {q.data && !s && <p className="py-1 text-xs text-muted-foreground">Too little history yet to measure this vault: it needs at least four points of its published record.</p>}
          {s && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <Tile label="Return a year" value={pct(s.annualReturn)} cls={tone(s.annualReturn)} sub={`${pct(s.totalReturn, 0)} since ${day(s.from)}`} title="Compound annual growth of a dollar left in the vault since its first day." />
                <Tile label="Volatility a year" value={plain(s.annualVol)} sub={`${plain(s.positive, 0)} of periods up`} title="How much the return varies, as a yearly figure." />
                <Tile label="Sharpe" value={ratio(s.sharpe)} sub="return per unit of volatility" title="Annual return over annual volatility, with the risk-free rate taken as zero. Above 1 is good, above 2 is rare." />
                <Tile label="Sortino" value={ratio(s.sortino)} sub="counts only the losing periods" title="Like Sharpe, but only the downside counts as risk. Very high when a vault has had few losing periods." />
                <Tile
                  label="Max drawdown"
                  value={plain(dd?.depth)}
                  cls="text-red-400"
                  sub={dd ? `${day(dd.peakAt)} → ${day(dd.troughAt)}${dd.recoveredAt ? `, back ${day(dd.recoveredAt)}` : ", not yet recovered"}` : "never below a high"}
                  title="The deepest fall from a high, on the points the vault publishes. A fall and recovery inside one period is not seen."
                />
                <Tile label="Calmar" value={ratio(s.calmar)} sub="annual return over max drawdown" />
                <Tile label="Correlation to BTC" value={ratio(s.corr)} sub={s.corr == null ? "too few periods" : Math.abs(s.corr) < 0.2 ? "moves on its own" : s.corr > 0 ? "moves with BTC" : "moves against BTC"} title="From −1 (opposite) through 0 (unrelated) to +1 (together), over the same periods." />
                <Tile label="Beta to BTC" value={ratio(s.beta)} sub="its move per 1% of BTC's" />
                <Tile label="When BTC rose" value={pct(s.whenBtcUp)} cls={tone(s.whenBtcUp)} sub="average period" />
                <Tile label="When BTC fell" value={pct(s.whenBtcDown)} cls={tone(s.whenBtcDown)} sub="average period" />
                <Tile label="Best period" value={pct(s.best?.r)} cls="text-emerald-400" sub={s.best ? `to ${day(s.best.t)}` : undefined} />
                <Tile label="Worst period" value={pct(s.worst?.r)} cls="text-red-400" sub={s.worst ? `to ${day(s.worst.t)}` : undefined} />
              </div>

              <IndexChart vault={q.data!.index} btc={q.data!.btcIndex} />

              {q.data!.events.length > 0 && (
                <div data-testid={`vault-events-${address}`}>
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">When the market did its worst</p>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[30rem] text-xs">
                      <tbody>
                        {(["named", "btc-period", "btc-drawdown"] as const).map((kind) => {
                          const rows = q.data!.events.filter((e) => e.kind === kind);
                          if (!rows.length) return null;
                          return [
                            <tr key={kind}>
                              <td colSpan={4} className="pb-0.5 pt-2 text-[10px] uppercase tracking-wide text-muted-foreground">
                                {KIND[kind]}
                              </td>
                            </tr>,
                            ...rows.map((e, i) => (
                              <tr key={`${kind}-${i}`} className="border-t border-border/40">
                                <td className="py-1 pr-2">{e.label}</td>
                                <td className="whitespace-nowrap px-1 py-1 font-mono text-[11px] text-muted-foreground">
                                  {day(e.from)} → {day(e.to)}
                                </td>
                                <td className={`whitespace-nowrap px-1 py-1 text-right font-mono font-semibold ${tone(e.vault)}`}>vault {pct(e.vault)}</td>
                                <td className={`whitespace-nowrap py-1 pl-1 text-right font-mono ${tone(e.btc)}`}>BTC {pct(e.btc)}</td>
                              </tr>
                            )),
                          ];
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <p className="text-[10px] leading-snug text-muted-foreground">
                From the vault's own published history: {s.periods} periods, typically {Math.round(s.typicalDays)} days each. Returns are the P&amp;L made in a period over the vault's value at its start, so deposits and withdrawals do not count as
                performance. An event is shown as the whole period it fell in, with BTC over the same dates; a one-day crash inside a two-week period is averaged into it. Risk-free rate taken as zero. The vault's record, not your own entry and exit.
              </p>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

export function VaultPerformanceList({ vaults }: { vaults: { address: string; name: string }[] }) {
  // One card a vault, however many addresses hold it.
  const seen = new Set<string>();
  const unique = vaults.filter((v) => (seen.has(v.address) ? false : (seen.add(v.address), true)));
  if (!unique.length) return null;
  return (
    <div className="mt-3 space-y-3" data-testid="vault-performance">
      {unique.map((v, i) => (
        <VaultPerformance key={v.address} address={v.address} name={v.name} open={i < 3} />
      ))}
    </div>
  );
}
