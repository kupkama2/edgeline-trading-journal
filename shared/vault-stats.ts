/**
 * How a Hyperliquid vault has performed: risk-adjusted return, drawdown,
 * how it moves with BTC, and what it did in the market's worst stretches.
 *
 * The venue publishes a vault's history as two series on the same stamps:
 * its account value and its cumulative P&L. Account value moves with
 * deposits and withdrawals, so it is not a return; the P&L made over a
 * period, over the value at its start, is. Those period returns compound
 * into an index that starts at one: what a dollar left in the vault from
 * its first day became, whatever anyone deposited since.
 *
 * The history is sparse and uneven (a point a week, sometimes a fortnight),
 * so nothing here assumes equal periods. The annual figures weigh each
 * period by its own length, and anything about a single day (a crash, a
 * wick) can only be seen as the whole period it fell in. Every figure says
 * what it was measured over.
 *
 * Sharpe and Sortino take the risk-free rate as zero.
 */

export interface Sample {
  t: number;
  value: number;
}

export interface Period {
  /** The period runs from `from` to `t`. */
  from: number;
  t: number;
  /** The vault's return over it, as a fraction. */
  r: number;
  /** BTC's return over the same stretch, when its price is known at both ends. */
  btc: number | null;
}

const YEAR_MS = 365.25 * 86400_000;
const DAY_MS = 86400_000;

/**
 * Period returns from the two series: P&L made over the period, over the
 * account value at its start. A period that starts from nothing (the day
 * the vault was funded) has no return and is left out.
 */
export function vaultPeriods(accountValue: Sample[], pnl: Sample[]): Omit<Period, "btc">[] {
  const pnlAt = new Map(pnl.map((p) => [p.t, p.value]));
  const rows = accountValue.filter((a) => pnlAt.has(a.t)).sort((a, b) => a.t - b.t);
  const out: Omit<Period, "btc">[] = [];
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1];
    if (!(before.value > 0) || rows[i].t <= before.t) continue;
    const r = (pnlAt.get(rows[i].t)! - pnlAt.get(before.t)!) / before.value;
    // A loss of everything and more is a deposit landing mid-period, not a return.
    if (!Number.isFinite(r) || r <= -1) continue;
    out.push({ from: before.t, t: rows[i].t, r });
  }
  return out;
}

/**
 * The weekly record with its finer recent stretch laid in: the venue keeps a
 * point a week for a vault's whole life but several a day for its last
 * month. A fall and rebound inside a week is invisible on the weekly points,
 * so wherever the finer periods reach, they replace the weekly ones.
 */
export function spliceFiner<P extends { from: number; t: number; r: number }>(coarse: P[], fine: P[]): P[] {
  if (fine.length < 2) return coarse;
  const start = fine[0].from;
  const before = coarse.filter((p) => p.t <= start);
  // A coarse period that straddles the start of the fine record is cut where the fine record begins, keeping its share of the return by time.
  const over = coarse.find((p) => p.from < start && p.t > start);
  if (over) before.push({ ...over, t: start, r: (1 + over.r) ** ((start - over.from) / (over.t - over.from)) - 1 });
  return [...before, ...fine];
}

/** The periods inside the last `days` of the record. */
export function lastDays<P extends { from: number; t: number }>(periods: P[], days: number): P[] {
  if (!periods.length) return periods;
  const cut = periods[periods.length - 1].t - days * DAY_MS;
  return periods.filter((p) => p.from >= cut - DAY_MS / 2);
}

/** A run of periods compounded into one return; null for none. */
export const compound = (periods: { r: number }[]): number | null => (periods.length ? periods.reduce((v, p) => v * (1 + p.r), 1) - 1 : null);

/**
 * Calendar months' returns (UTC). A period that straddles two months is
 * shared between them by the time it spent in each, as a log return, so a
 * week from the 28th to the 4th counts partly in both.
 */
export function monthlyReturns(periods: { from: number; t: number; r: number }[]): { month: string; r: number; covered: number }[] {
  const logs = new Map<string, { lr: number; ms: number }>();
  periods.forEach((p) => {
    const lr = Math.log(1 + p.r);
    const len = p.t - p.from;
    if (!(len > 0) || !Number.isFinite(lr)) return;
    let a = p.from;
    while (a < p.t) {
      const d = new Date(a);
      const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      const b = Math.min(next, p.t);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      const m = logs.get(key) ?? { lr: 0, ms: 0 };
      m.lr += (lr * (b - a)) / len;
      m.ms += b - a;
      logs.set(key, m);
      a = b;
    }
  });
  return Array.from(logs.entries())
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map(([month, m]) => {
      const [y, mo] = month.split("-").map(Number);
      const days = (Date.UTC(y, mo, 1) - Date.UTC(y, mo - 1, 1)) / DAY_MS;
      return { month, r: Math.exp(m.lr) - 1, covered: Math.min(1, m.ms / DAY_MS / days) };
    });
}

/** A price at a moment from daily closes: the last close at or before it, if one lies within three days. */
export function priceAt(closes: Sample[], t: number): number | null {
  let lo = 0;
  let hi = closes.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (closes[mid].t <= t) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at >= 0 && t - closes[at].t <= 3 * DAY_MS ? closes[at].value : null;
}

/** The periods with BTC's return over each beside the vault's. */
export function withBtc(periods: Omit<Period, "btc">[], btcCloses: Sample[]): Period[] {
  const sorted = btcCloses.slice().sort((a, b) => a.t - b.t);
  return periods.map((p) => {
    // BTC is known a close a day: a period of hours would read its move as nothing.
    if (p.t - p.from < 2 * DAY_MS) return { ...p, btc: null };
    const a = priceAt(sorted, p.from);
    const b = priceAt(sorted, p.t);
    return { ...p, btc: a != null && b != null && a > 0 ? b / a - 1 : null };
  });
}

export interface Drawdown {
  /** Peak to trough, as a negative fraction. */
  depth: number;
  peakAt: number;
  troughAt: number;
  /** When the index was back above the peak; null while it is still under it. */
  recoveredAt: number | null;
}

/** The deepest fall of an index from a high, and when it came back. */
export function maxDrawdown(index: Sample[]): Drawdown | null {
  let peak = index[0];
  let worst: Drawdown | null = null;
  if (!peak) return null;
  for (const p of index) {
    if (p.value > peak.value) peak = p;
    const depth = p.value / peak.value - 1;
    if (depth < 0 && (!worst || depth < worst.depth)) worst = { depth, peakAt: peak.t, troughAt: p.t, recoveredAt: null };
  }
  if (worst) {
    const peakValue = index.find((p) => p.t === worst!.peakAt)!.value;
    worst.recoveredAt = index.find((p) => p.t > worst!.troughAt && p.value >= peakValue)?.t ?? null;
  }
  return worst;
}

/** The index a run of returns compounds into, starting at one where the first period starts. */
export function indexOf(periods: { from: number; t: number; r: number }[]): Sample[] {
  if (!periods.length) return [];
  const out: Sample[] = [{ t: periods[0].from, value: 1 }];
  let v = 1;
  for (const p of periods) {
    v *= 1 + p.r;
    out.push({ t: p.t, value: v });
  }
  return out;
}

export interface VaultStats {
  from: number;
  to: number;
  periods: number;
  /** The usual length of a period, in days: how fine the history is. */
  typicalDays: number;
  totalReturn: number;
  /** Compound annual growth of the index. */
  annualReturn: number;
  annualVol: number | null;
  sharpe: number | null;
  sortino: number | null;
  drawdown: Drawdown | null;
  /** Annual return over the deepest drawdown. */
  calmar: number | null;
  best: { r: number; from: number; t: number } | null;
  worst: { r: number; from: number; t: number } | null;
  /** The share of periods that made money. */
  positive: number;
  /** Against BTC over the same periods; null with too few periods that have a BTC price. */
  corr: number | null;
  beta: number | null;
  /** The vault's average return in the periods BTC rose, and in those it fell. */
  whenBtcUp: number | null;
  whenBtcDown: number | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * The figures, from uneven periods. A period's log return is taken as drift
 * times its length plus noise whose variance grows with its length, so the
 * annual drift is the whole log return over the whole time and the annual
 * variance is the average of each period's squared surprise over its own
 * length. Downside deviation counts only the losing periods, the same way.
 */
export function vaultStats(periods: Period[]): VaultStats | null {
  if (periods.length < 4) return null;
  const idx = indexOf(periods);
  const from = periods[0].from;
  const to = periods[periods.length - 1].t;
  const years = (to - from) / YEAR_MS;
  if (!(years > 0)) return null;
  const total = idx[idx.length - 1].value - 1;
  const logs = periods.map((p) => ({ lr: Math.log(1 + p.r), dt: (p.t - p.from) / YEAR_MS }));
  const drift = logs.reduce((s, x) => s + x.lr, 0) / years;
  const variance = logs.reduce((s, x) => s + (x.lr - drift * x.dt) ** 2 / x.dt, 0) / (logs.length - 1);
  const downVar = logs.reduce((s, x) => s + Math.min(0, x.lr) ** 2 / x.dt, 0) / logs.length;
  const vol = Math.sqrt(variance);
  const down = Math.sqrt(downVar);
  const annualReturn = Math.pow(1 + total, 1 / years) - 1;
  const dd = maxDrawdown(idx);
  const lengths = periods.map((p) => (p.t - p.from) / DAY_MS).sort((a, b) => a - b);
  const by = (pick: (a: Period, b: Period) => boolean) => periods.reduce((m, p) => (pick(p, m) ? p : m), periods[0]);
  const best = by((a, b) => a.r > b.r);
  const worst = by((a, b) => a.r < b.r);

  const paired = periods.filter((p): p is Period & { btc: number } => p.btc != null);
  let corr: number | null = null;
  let beta: number | null = null;
  let whenBtcUp: number | null = null;
  let whenBtcDown: number | null = null;
  if (paired.length >= 8) {
    const mv = mean(paired.map((p) => p.r));
    const mb = mean(paired.map((p) => p.btc));
    const cov = paired.reduce((s, p) => s + (p.r - mv) * (p.btc - mb), 0);
    const vv = paired.reduce((s, p) => s + (p.r - mv) ** 2, 0);
    const vb = paired.reduce((s, p) => s + (p.btc - mb) ** 2, 0);
    corr = vv > 0 && vb > 0 ? cov / Math.sqrt(vv * vb) : null;
    beta = vb > 0 ? cov / vb : null;
    const ups = paired.filter((p) => p.btc > 0);
    const downs = paired.filter((p) => p.btc < 0);
    whenBtcUp = ups.length ? mean(ups.map((p) => p.r)) : null;
    whenBtcDown = downs.length ? mean(downs.map((p) => p.r)) : null;
  }
  return {
    from,
    to,
    periods: periods.length,
    typicalDays: lengths[Math.floor(lengths.length / 2)],
    totalReturn: total,
    annualReturn,
    annualVol: vol > 0 ? vol : null,
    sharpe: vol > 0 ? drift / vol : null,
    sortino: down > 0 ? drift / down : null,
    drawdown: dd,
    calmar: dd && dd.depth < 0 ? annualReturn / Math.abs(dd.depth) : null,
    best: { r: best.r, from: best.from, t: best.t },
    worst: { r: worst.r, from: worst.from, t: worst.t },
    positive: periods.filter((p) => p.r > 0).length / periods.length,
    corr,
    beta,
    whenBtcUp,
    whenBtcDown,
  };
}

/* --------------------------------- the events --------------------------------- */

export interface VaultEvent {
  kind: "named" | "btc-period" | "btc-drawdown";
  label: string;
  from: number;
  to: number;
  vault: number;
  btc: number | null;
}

/** The vault's return across a stretch: every period that overlaps it, compounded. Null when none does. */
export function returnAcross(periods: Period[], from: number, to: number): { r: number; from: number; to: number } | null {
  const hit = periods.filter((p) => p.t > from && p.from < to);
  if (!hit.length) return null;
  return { r: hit.reduce((v, p) => v * (1 + p.r), 1) - 1, from: hit[0].from, to: hit[hit.length - 1].t };
}

/** The days the market broke, by name. Each is looked up as the period of the vault's history it fell in. */
export const NAMED_EVENTS: { label: string; from: string; to: string }[] = [
  { label: "10 Oct 2025 liquidation cascade", from: "2025-10-10", to: "2025-10-12" },
  { label: "Aug 2024 yen carry unwind", from: "2024-08-02", to: "2024-08-06" },
  { label: "Apr 2025 tariff sell-off", from: "2025-04-02", to: "2025-04-09" },
];

/** BTC's falls of a fifth or more from a high, on daily closes: each from its peak to its low. */
export function btcDrawdowns(closes: Sample[], min = 0.2): { from: number; to: number; depth: number }[] {
  const out: { from: number; to: number; depth: number }[] = [];
  const sorted = closes.slice().sort((a, b) => a.t - b.t);
  let peak = sorted[0];
  let trough = sorted[0];
  if (!peak) return out;
  const close = () => {
    const depth = trough.value / peak.value - 1;
    if (depth <= -min) out.push({ from: peak.t, to: trough.t, depth });
  };
  for (const p of sorted) {
    if (p.value >= peak.value) {
      // A new high ends the fall before it.
      close();
      peak = p;
      trough = p;
    } else if (p.value < trough.value) trough = p;
  }
  close();
  return out.sort((a, b) => a.depth - b.depth);
}

const dayLabel = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * What the vault did when the market did its worst: the named days, BTC's
 * five worst periods of the vault's own history, and each BTC fall of a
 * fifth or more. A vault that holds up in these is doing something other
 * than being long.
 */
export function vaultEvents(periods: Period[], btcCloses: Sample[]): VaultEvent[] {
  if (!periods.length) return [];
  const start = periods[0].from;
  const end = periods[periods.length - 1].t;
  const sorted = btcCloses.slice().sort((a, b) => a.t - b.t);
  const btcOver = (from: number, to: number) => {
    const a = priceAt(sorted, from);
    const b = priceAt(sorted, to);
    return a != null && b != null && a > 0 ? b / a - 1 : null;
  };
  const out: VaultEvent[] = [];
  for (const e of NAMED_EVENTS) {
    const from = new Date(`${e.from}T00:00:00Z`).getTime();
    const to = new Date(`${e.to}T23:59:59Z`).getTime();
    if (to < start || from > end) continue;
    const got = returnAcross(periods, from, to);
    if (got) out.push({ kind: "named", label: e.label, from: got.from, to: got.to, vault: got.r, btc: btcOver(got.from, got.to) });
  }
  const worst = periods
    .filter((p): p is Period & { btc: number } => p.btc != null && p.btc < 0)
    .sort((a, b) => a.btc - b.btc)
    .slice(0, 5);
  for (const p of worst) out.push({ kind: "btc-period", label: `BTC ${(p.btc * 100).toFixed(1)}% in ${Math.round((p.t - p.from) / DAY_MS)} days`, from: p.from, to: p.t, vault: p.r, btc: p.btc });
  for (const d of btcDrawdowns(
    sorted.filter((c) => c.t >= start && c.t <= end),
    0.2,
  ).slice(0, 5)) {
    const got = returnAcross(periods, d.from, d.to);
    if (got) out.push({ kind: "btc-drawdown", label: `BTC fell ${Math.abs(d.depth * 100).toFixed(0)}% (${dayLabel(d.from)} to ${dayLabel(d.to)})`, from: got.from, to: got.to, vault: got.r, btc: btcOver(got.from, got.to) });
  }
  return out;
}
