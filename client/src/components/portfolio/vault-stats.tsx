import { KEPT_GC_MS } from "@/lib/kept-queries";
import { useMemo, useState } from "react";
import { downColor, upColor } from "@/lib/chart-theme";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { compound, indexOf, lastDays, monthlyReturns, maxDrawdown, vaultStats, type Period, type Sample, type VaultEvent, type VaultStats } from "@shared/vault-stats";

/**
 * How each vault held has performed, from its own published history: the
 * risk-adjusted figures, a dollar in the vault against a dollar in BTC, and
 * what it did in the market's worst stretches. The history comes a point a
 * week or a fortnight, and the page says so: a crash that lasted a day is
 * seen here as the period it fell in.
 *
 * On the Portfolio page each vault is one folded line with its headline
 * figures; the line opens the vault's own page, where the record can be
 * cut to a window, read period by period and sorted.
 */
interface Body {
  address: string;
  name: string;
  at: string;
  stats: VaultStats | null;
  events: VaultEvent[];
  index: Sample[];
  btcIndex: Sample[];
  periods: Period[];
}

const pct = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const plain = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
const ratio = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? "—" : x.toFixed(2));
const day = (t: number) => new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "2-digit" });
const tone = (x: number | null | undefined) => (x == null ? "text-muted-foreground" : x >= 0 ? "text-gain" : "text-loss");

function Tile({ label, value, sub, cls = "", title }: { label: string; value: string; sub?: string; cls?: string; title?: string }) {
  return (
    <div className="rounded-md bg-secondary/40 px-2.5 py-2" title={title}>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`font-mono text-base font-semibold leading-tight ${cls}`}>{value}</p>
      {sub && <p className="text-[11px] leading-snug text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** A dollar in the vault and a dollar in BTC from the same day, on one scale; the pointer reads any point of it. */
function IndexChart({ vault, btc }: { vault: Sample[]; btc: Sample[] }) {
  const [at, setAt] = useState<number | null>(null);
  if (vault.length < 2) return null;
  const W = 600;
  const H = 170;
  const all = [...vault, ...btc];
  const t0 = vault[0].t;
  const t1 = vault[vault.length - 1].t;
  // Growth is multiplicative: on a log scale a steady vault is a straight line, and a doubling is the same height anywhere.
  const lo = Math.log(Math.min(...all.map((p) => p.value)));
  const hi = Math.log(Math.max(...all.map((p) => p.value)));
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => H - 6 - ((Math.log(v) - lo) / (hi - lo || 1)) * (H - 14);
  const path = (pts: Sample[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const i = at == null ? vault.length - 1 : at;
  const v = vault[i];
  const b = btc.find((p) => p.t === v.t) ?? null;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - box.left) / (box.width || 1)) * (t1 - t0);
    let best = 0;
    for (let n = 1; n < vault.length; n++) if (Math.abs(vault[n].t - t) < Math.abs(vault[best].t - t)) best = n;
    setAt(best);
  };
  return (
    <div data-testid="vault-index-chart">
      <p className="mb-1 flex flex-wrap gap-x-4 font-mono text-[12px]">
        <span className="text-gain">— $1 in the vault → ${v.value.toFixed(2)}</span>
        {b && <span className="text-amber-400">— $1 in BTC → ${b.value.toFixed(2)}</span>}
        <span className="text-muted-foreground">
          {day(t0)} to {day(v.t)} · log scale
        </span>
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full touch-none" preserveAspectRatio="none" role="img" aria-label="A dollar in the vault against a dollar in BTC" onPointerMove={onMove} onPointerLeave={() => setAt(null)}>
        <line x1="0" x2={W} y1={y(1)} y2={y(1)} stroke="#64748b" strokeWidth="1" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        {btc.length > 1 && <path d={path(btc)} fill="none" stroke="#fbbf24" strokeWidth="1.25" opacity="0.85" vectorEffect="non-scaling-stroke" />}
        <path d={path(vault)} fill="none" stroke={upColor()} strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
        {at != null && <line x1={x(v.t)} x2={x(v.t)} y1="0" y2={H} stroke="#94a3b8" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  );
}

/** How far under its last high the vault stood at each point: the shape of its losses, not just the deepest one. */
function UnderwaterChart({ index }: { index: Sample[] }) {
  if (index.length < 2) return null;
  const W = 600;
  const H = 70;
  let peak = index[0].value;
  const under = index.map((p) => {
    peak = Math.max(peak, p.value);
    return { t: p.t, value: p.value / peak - 1 };
  });
  const worst = Math.min(...under.map((p) => p.value), -0.001);
  const t0 = index[0].t;
  const t1 = index[index.length - 1].t;
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => (v / worst) * (H - 4);
  const line = under.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  return (
    <div data-testid="vault-underwater-chart">
      <p className="mb-1 font-mono text-[12px] text-muted-foreground">
        Under its last high · deepest <span className="text-loss">{plain(worst)}</span>
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" preserveAspectRatio="none" role="img" aria-label="How far the vault stood under its last high">
        <path d={`${line} L${W},0 L0,0 Z`} fill={downColor()} opacity="0.25" />
        <path d={line} fill="none" stroke={downColor()} strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

const KIND: Record<VaultEvent["kind"], string> = { named: "The days the market broke", "btc-period": "BTC's five worst periods", "btc-drawdown": "BTC's falls of a fifth or more" };

function useVaultStats(address: string, enabled = true) {
  return useQuery<Body>({
    queryKey: ["/api/portfolio/vault-stats", address],
    queryFn: async () => {
      const r = await fetch(`/api/portfolio/vault-stats?address=${address}`, { credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? String(r.status));
      return r.json();
    },
    enabled,
    staleTime: 60 * 60_000,
    // Kept in the browser for a day: the vault's record gains a point a week.
    gcTime: KEPT_GC_MS,
    retry: false,
  });
}

/** One folded line a vault on the Portfolio page: its headline figures, and the way into its own page. */
export function VaultLine({ address, name, sub = "performance and risk" }: { address: string; name: string; sub?: string }) {
  const q = useVaultStats(address);
  // The last twelve months, not the vault's whole life: a vault that did well two years ago and badly since should read as it is now.
  const year = useMemo(() => lastDays(q.data?.periods ?? [], 365), [q.data]);
  const s = useMemo(() => (year.length ? vaultStats(year) : null), [year]);
  const r12 = s ? compound(year) : null;
  const r30 = useMemo(() => compound(lastDays(q.data?.periods ?? [], 30)), [q.data]);
  const short = s ? (s.to - s.from) / 86400_000 < 330 : false;
  return (
    <Link
      href={`/portfolio/vaults/${address}`}
      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-md border border-card-border bg-card px-3 py-2.5 transition-colors hover:border-primary/40"
      data-testid={`vault-stats-${address}`}
    >
      <span className="text-sm font-semibold">{name}</span>
      {sub && <span className="text-[12px] text-muted-foreground">{sub}</span>}
      <span className="ml-auto flex flex-wrap items-baseline gap-x-3 font-mono text-[12px] text-muted-foreground">
        {q.isLoading && <span>reading…</span>}
        {q.isError && <span className="text-amber-500">not read just now</span>}
        {q.data && !s && <span>too little history yet</span>}
        {s && (
          <>
            <span title={short ? `The vault is younger than a year: this is since ${day(s.from)}.` : "Compounded over the last twelve months."}>
              {short ? `since ${day(s.from)}` : "12 mo"} <span className={tone(r12)}>{pct(r12)}</span>
            </span>
            <span title="Compounded over the last thirty days, from the venue's finer recent record.">
              30 d <span className={tone(r30)}>{pct(r30)}</span>
            </span>
            <span title="Over the same twelve months.">
              Sharpe <span className="text-foreground">{ratio(s.sharpe)}</span>
            </span>
            <span title="The deepest fall from a high in the same twelve months.">
              max drawdown <span className="text-loss">{plain(s.drawdown?.depth)}</span>
            </span>
            <span className="hidden sm:inline">
              BTC corr <span className="text-foreground">{ratio(s.corr)}</span>
            </span>
          </>
        )}
      </span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" />
    </Link>
  );
}

export function VaultPerformanceList({ vaults }: { vaults: { address: string; name: string }[] }) {
  // One line a vault, however many addresses hold it.
  const seen = new Set<string>();
  const unique = vaults.filter((v) => (seen.has(v.address) ? false : (seen.add(v.address), true)));
  if (!unique.length) return null;
  return (
    <div className="mt-3 space-y-2" data-testid="vault-performance">
      {unique.map((v) => (
        <VaultLine key={v.address} address={v.address} name={v.name} />
      ))}
    </div>
  );
}

/** Each calendar month's return, newest first, so a vault's months can be read against an explorer's. */
function MonthlyRow({ periods }: { periods: Period[] }) {
  const months = useMemo(() => monthlyReturns(periods).reverse(), [periods]);
  if (!months.length) return null;
  return (
    <div className="space-y-1.5" data-testid="vault-monthly">
      <h3 className="text-[12px] font-medium text-muted-foreground">Month by month</h3>
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
        {months.map((m) => (
          <div key={m.month} className="rounded border border-border px-2 py-1 text-center" title={m.covered < 0.95 ? `Only ${Math.round(m.covered * 100)}% of the month is in the record.` : undefined}>
            <div className="text-[11px] text-muted-foreground">
              {new Date(`${m.month}-15T00:00:00Z`).toLocaleDateString([], { month: "short", year: "2-digit" })}
              {m.covered < 0.95 ? "*" : ""}
            </div>
            <div className={`font-mono text-[12px] ${tone(m.r)}`}>{pct(m.r)}</div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Time-weighted: the P&amp;L made in each stretch over the vault's value at its start, compounded, so deposits and withdrawals do not count as gains or losses. Explorers that divide a month's P&amp;L by the vault's value at one moment can show quite different months for a vault whose size changed a lot.
      </p>
    </div>
  );
}

const WINDOWS: { id: string; label: string; days: number | null }[] = [
  { id: "all", label: "All", days: null },
  { id: "2y", label: "2 years", days: 730 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "6m", label: "6 months", days: 182 },
  { id: "3m", label: "3 months", days: 91 },
];
type SortKey = "t" | "r" | "btc" | "diff";

/** A vault's whole record on its own page: cut to a window, read point by point, sorted period by period. */
export function VaultExplorer({ address }: { address: string }) {
  const q = useVaultStats(address);
  const [win, setWin] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: "t", down: true });
  const [showAll, setShowAll] = useState(false);
  const all = q.data?.periods ?? [];
  const days = WINDOWS.find((w) => w.id === win)?.days ?? null;
  const periods = useMemo(() => {
    if (days == null || !all.length) return all;
    const cut = all[all.length - 1].t - days * 86400_000;
    return all.filter((p) => p.from >= cut);
  }, [all, days]);
  // The window's own figures, worked from the same periods the server used for the whole record.
  const s = useMemo(() => (days == null ? (q.data?.stats ?? null) : vaultStats(periods)), [days, periods, q.data]);
  const index = useMemo(() => indexOf(periods), [periods]);
  const btcIndex = useMemo(() => {
    const out: Sample[] = [];
    let v = 1;
    for (let i = 0; i < periods.length; i++) {
      if (periods[i].btc == null) return [];
      if (i === 0) out.push({ t: periods[0].from, value: 1 });
      v *= 1 + (periods[i].btc as number);
      out.push({ t: periods[i].t, value: v });
    }
    return out;
  }, [periods]);
  const dd = useMemo(() => (days == null ? (s?.drawdown ?? null) : maxDrawdown(index)), [days, s, index]);
  const events = useMemo(() => (q.data?.events ?? []).filter((e) => !periods.length || e.to >= periods[0].from), [q.data, periods]);
  const rows = useMemo(() => {
    const val = (p: Period): number => (sort.key === "t" ? p.t : sort.key === "r" ? p.r : sort.key === "btc" ? (p.btc ?? -Infinity) : p.btc == null ? -Infinity : p.r - p.btc);
    return periods.slice().sort((a, b) => (sort.down ? val(b) - val(a) : val(a) - val(b)));
  }, [periods, sort]);
  const biggest = Math.max(0.0001, ...periods.map((p) => Math.max(Math.abs(p.r), Math.abs(p.btc ?? 0))));
  const head = (key: SortKey, label: string, cls = "") => (
    <th className={`px-1 py-1 font-normal ${cls}`}>
      <button type="button" className={`hover:text-foreground ${sort.key === key ? "text-foreground" : ""}`} onClick={() => setSort((v) => ({ key, down: v.key === key ? !v.down : true }))} data-testid={`vault-sort-${key}`}>
        {label}
        {sort.key === key ? (sort.down ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );
  const bar = (x: number | null) =>
    x == null ? null : (
      <span className="relative mx-1 hidden h-2 w-24 shrink-0 rounded-sm bg-secondary/40 sm:inline-block" aria-hidden>
        <span className={`absolute top-0 h-2 rounded-sm ${x >= 0 ? "left-1/2 bg-gain/70" : "right-1/2 bg-loss/70"}`} style={{ width: `${Math.min(50, (Math.abs(x) / biggest) * 50)}%` }} />
      </span>
    );

  if (q.isLoading) return <p className="py-6 text-center text-xs text-muted-foreground">Reading the vault's history…</p>;
  if (q.isError) return <p className="py-4 text-xs text-amber-500">{String((q.error as Error)?.message ?? "The vault's history could not be read.")}</p>;
  if (!q.data) return null;
  return (
    <div className="space-y-4" data-testid={`vault-explorer-${address}`}>
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Window">
        {WINDOWS.map((w) => (
          <button
            key={w.id}
            type="button"
            role="tab"
            aria-selected={win === w.id}
            className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${win === w.id ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
            onClick={() => setWin(w.id)}
            data-testid={`vault-window-${w.id}`}
          >
            {w.label}
          </button>
        ))}
        {periods.length > 0 && (
          <span className="ml-2 font-mono text-[12px] text-muted-foreground">
            {day(periods[0].from)} to {day(periods[periods.length - 1].t)} · {periods.length} periods
          </span>
        )}
      </div>

      {!s && <p className="text-xs text-muted-foreground">Too little history in this window to measure: it needs at least four points of the vault's published record. Try a longer one.</p>}
      {s && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Return" value={pct(s.totalReturn)} cls={tone(s.totalReturn)} sub={`since ${day(s.from)}${(s.to - s.from) / 86400_000 > 400 ? ` · ${pct(s.annualReturn)} a year compounded` : ""}`} title="What a dollar left in the vault over this window became, deposits and withdrawals taken out. Over more than a year, also as a yearly rate." />
            <Tile label="Volatility a year" value={plain(s.annualVol)} sub={`${plain(s.positive, 0)} of periods up`} title="How much the return varies, as a yearly figure." />
            <Tile label="Sharpe" value={ratio(s.sharpe)} sub="return per unit of volatility" title="Annual return over annual volatility, with the risk-free rate taken as zero. Above 1 is good, above 2 is rare." />
            <Tile label="Sortino" value={ratio(s.sortino)} sub="counts only the losing periods" title="Like Sharpe, but only the downside counts as risk. Very high when a vault has had few losing periods." />
            <Tile
              label="Max drawdown"
              value={plain(dd?.depth)}
              cls="text-loss"
              sub={dd ? `${day(dd.peakAt)} → ${day(dd.troughAt)}${dd.recoveredAt ? `, back ${day(dd.recoveredAt)}` : ", not yet recovered"}` : "never below a high"}
              title="The deepest fall from a high, on the points the vault publishes: a point a week, and several a day over the last month. A fall and recovery inside one week before that is not seen."
            />
            <Tile label="Calmar" value={ratio(s.calmar)} sub="annual return over max drawdown" />
            <Tile label="Correlation to BTC" value={ratio(s.corr)} sub={s.corr == null ? "too few periods" : Math.abs(s.corr) < 0.2 ? "moves on its own" : s.corr > 0 ? "moves with BTC" : "moves against BTC"} title="From −1 (opposite) through 0 (unrelated) to +1 (together), over the same periods." />
            <Tile label="Beta to BTC" value={ratio(s.beta)} sub="its move per 1% of BTC's" />
            <Tile label="When BTC rose" value={pct(s.whenBtcUp)} cls={tone(s.whenBtcUp)} sub="average period" />
            <Tile label="When BTC fell" value={pct(s.whenBtcDown)} cls={tone(s.whenBtcDown)} sub="average period" />
            <Tile label="Best period" value={pct(s.best?.r)} cls="text-gain" sub={s.best ? `to ${day(s.best.t)}` : undefined} />
            <Tile label="Worst period" value={pct(s.worst?.r)} cls="text-loss" sub={s.worst ? `to ${day(s.worst.t)}` : undefined} />
          </div>

          <Card className="space-y-3 border-card-border bg-card p-3 sm:p-4">
            <IndexChart vault={index} btc={btcIndex} />
            <UnderwaterChart index={index} />
          </Card>
          <MonthlyRow periods={periods} />
        </>
      )}

      {events.length > 0 && (
        <Card className="border-card-border bg-card p-3 sm:p-4" data-testid={`vault-events-${address}`}>
          <p className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">When the market did its worst</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-xs">
              <tbody>
                {(["named", "btc-period", "btc-drawdown"] as const).map((kind) => {
                  const list = events.filter((e) => e.kind === kind);
                  if (!list.length) return null;
                  return [
                    <tr key={kind}>
                      <td colSpan={4} className="pb-0.5 pt-2 text-[11px] uppercase tracking-wide text-muted-foreground">
                        {KIND[kind]}
                      </td>
                    </tr>,
                    ...list.map((e, i) => (
                      <tr key={`${kind}-${i}`} className="border-t border-border/40">
                        <td className="py-1 pr-2">{e.label}</td>
                        <td className="whitespace-nowrap px-1 py-1 font-mono text-[12px] text-muted-foreground">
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
        </Card>
      )}

      {rows.length > 0 && (
        <Card className="border-card-border bg-card p-3 sm:p-4" data-testid="vault-periods">
          <p className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Every period · tap a heading to sort</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[26rem] text-xs">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  {head("t", "Period")}
                  {head("r", "Vault", "text-right")}
                  {head("btc", "BTC", "text-right")}
                  {head("diff", "Vault over BTC", "text-right")}
                </tr>
              </thead>
              <tbody>
                {(showAll ? rows : rows.slice(0, 20)).map((p) => (
                  <tr key={p.t} className="border-t border-border/40" data-testid="vault-period-row">
                    <td className="whitespace-nowrap py-1 pr-2 font-mono text-[12px] text-muted-foreground">
                      {day(p.from)} → {day(p.t)}
                    </td>
                    <td className={`whitespace-nowrap px-1 py-1 text-right font-mono font-semibold ${tone(p.r)}`}>
                      {bar(p.r)}
                      {pct(p.r, 2)}
                    </td>
                    <td className={`whitespace-nowrap px-1 py-1 text-right font-mono ${tone(p.btc)}`}>
                      {bar(p.btc)}
                      {pct(p.btc, 2)}
                    </td>
                    <td className={`whitespace-nowrap py-1 pl-1 text-right font-mono ${tone(p.btc == null ? null : p.r - p.btc)}`}>{pct(p.btc == null ? null : p.r - p.btc, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 20 && (
            <button type="button" className="mt-2 text-[12px] text-sky-400 underline-offset-2 hover:underline" onClick={() => setShowAll((v) => !v)} data-testid="vault-periods-more">
              {showAll ? "Show the first 20" : `Show all ${rows.length}`}
            </button>
          )}
        </Card>
      )}

      {s && (
        <p className="text-[11px] leading-snug text-muted-foreground">
          From the vault's own published history: {s.periods} periods, typically {Math.round(s.typicalDays)} days each. Returns are the P&amp;L made in a period over the vault's value at its start, so deposits and withdrawals do not count as
          performance. An event is shown as the whole period it fell in, with BTC over the same dates; a one-day crash inside a two-week period is averaged into it. Risk-free rate taken as zero. The vault's record, not your own entry and exit.
        </p>
      )}
    </div>
  );
}
