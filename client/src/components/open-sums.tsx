/** The open trades together: what they would leave if all were closed now, and what is lost at their stops. His own money first; the prop firms' is never added in. */
import { fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import type { Money, OpenPnl, OpenRisk, openCoverage } from "@/lib/open-risk";

const NAME: Record<Money, string> = { real: "Real money", prop: "Prop" };
const heading = "text-right text-xs font-medium text-muted-foreground";
const amount = "flex min-w-0 flex-col items-end gap-x-2 text-right sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-end";
const tone = (n: number) => (n > 0 ? "text-gain" : n < 0 ? "text-loss" : "");

export function OpenSums({ sums, loading }: { sums: { money: Money; /** Accounts that never answered. */ missing: string[]; coverage: ReturnType<typeof openCoverage>; risk: OpenRisk; pnl: OpenPnl }[]; loading: boolean }) {
  return (
    <section aria-label="Open trades together" className="grid min-w-0 grid-cols-[minmax(4rem,0.8fr)_minmax(0,1.2fr)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5 tabular-nums [overflow-wrap:anywhere] sm:gap-x-4" data-testid="open-sums">
      <span />
      <h2 className={heading} title="If every open trade was closed at the price now, the fee of closing taken off. Ownit's fee, and that of an account with none in Settings, is not known.">Open P&amp;L</h2>
      <h2 className={heading} title="Lost if every stop is hit where it is now, before costs. What a stop has locked in is not taken off.">Open risk</h2>
      {sums.map(({ money, missing, coverage, risk, pnl }, i) => {
        const partial = missing.length + pnl.out.length + risk.out.length + pnl.noR.length > 0;
        const big = i ? "font-mono text-sm font-medium" : "font-mono text-base font-semibold leading-6 sm:text-xl";
        return (
          <div key={money} className="contents" data-testid={`open-${money}`}>
            <span className="text-[13px] font-medium">
              {NAME[money]}
              {!loading && partial && <span className="text-xs text-amber-500 max-sm:block sm:ml-2">{coverage.pnl || coverage.risk ? "Partial" : "Unavailable"}</span>}
            </span>
            <span className={amount}>
              <span className={`${big} ${loading ? "" : tone(pnl.usd)}`}>{loading ? "…" : coverage.pnl ? fmtMoney(pnl.usd) : "—"}</span>
              {!loading && coverage.pnlR && <span className={`font-mono text-xs ${tone(pnl.r)}`} title={pnl.noR.length ? `Without ${pnl.noR.join(", ")}: no first stop to measure by` : undefined}>{fmtR(pnl.r, 1)}</span>}
              {!loading && pnl.noR.length > 0 && <span className="text-xs text-amber-500">{pnl.noR.join(", ")} excluded from R</span>}
              {!loading && pnl.out.map((m) => <span key={m} className="text-xs text-amber-500" title="No price of now: not in this figure">{m} not counted</span>)}
            </span>
            <span className={amount}>
              <span className={big}>{loading ? "…" : coverage.risk ? fmtAmount(risk.usd) : "—"}</span>
              {!loading && coverage.risk && <span className="font-mono text-xs text-muted-foreground" title="Each trade counts as 1R, whatever its size and on however many accounts">{risk.r.toFixed(1)}R</span>}
              {!loading && risk.out.map((x) => <span key={x.market} className={`text-xs ${x.bare ? "text-loss" : "text-amber-500"}`} title="Not in this figure">{x.market} {x.bare ? "no stop" : "not counted"}</span>)}
            </span>
            {!loading && missing.length > 0 && (
              <span className="col-span-full -mt-1 text-xs text-amber-500" title="No answer: nothing on it is in these figures">{missing.join(", ")} not counted</span>
            )}
          </div>
        );
      })}
    </section>
  );
}
