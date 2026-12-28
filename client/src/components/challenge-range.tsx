import { fmtAmount, fmtFees, fmtMoney } from "@shared/metrics";
import { challengeEnds } from "@shared/propr-live";

/** The account between failing and passing, drawn as a trade between its stop and target. */
export function ChallengeRange({ size, total, day }: { size: number; total: number; day: number | null }) {
  const { fail, daily, pass } = challengeEnds(size, total, day);
  const x = (v: number) => Math.min(1, Math.max(0, (v - fail.at) / (pass.at - fail.at))) * 100;
  const start = x(0);
  const mark = x(total);
  const description = [
    day != null && `Today ${fmtMoney(day)}`,
    `Fails at ${fmtFees(size + fail.at)}`,
    daily && `Daily drawdown at ${fmtFees(size + daily.at)}`,
    `Passes at ${fmtFees(size + pass.at)}`,
    "Open trades included",
  ].filter(Boolean).join(" · ");
  const segment = (to: number, color: string) => <span className={`absolute h-1 rounded-full ${color}`} style={{ left: `${Math.min(start, to)}%`, width: `${Math.abs(to - start)}%` }} />;
  const away = (room: number, what: string) => <><b className="text-foreground">{fmtAmount(room)}</b> to {what}</>;
  return (
    <div className="min-w-0 text-xs tabular-nums text-muted-foreground" title={description} data-testid="propr-challenge">
      <p className="h-4">
        {/* Over its mark, but never past either end of the bar. */}
        {daily && <span className="relative inline-block -translate-x-1/2 whitespace-nowrap" style={{ left: `clamp(5rem, ${x(daily.at)}%, 100% - 5rem)` }} data-testid="propr-room-day">{away(daily.room, "daily drawdown")}</span>}
      </p>
      <div role="img" aria-label={description} className="relative my-2.5 h-1 rounded-full bg-muted-foreground/25">
        {segment(0, "bg-loss/40")}
        {segment(100, "bg-gain/40")}
        {segment(mark, total < 0 ? "bg-loss" : "bg-gain")}
        <span className="absolute -top-0.5 left-0 h-2 w-0.5 bg-loss" />
        <span className="absolute -top-0.5 right-0 h-2 w-0.5 bg-gain" />
        {daily && <span className="absolute -top-1.5 h-4 w-0.5 -translate-x-1/2 bg-loss" style={{ left: `${x(daily.at)}%` }} />}
        <span className="absolute -top-1.5 h-4 w-px bg-foreground" style={{ left: `${start}%` }} />
        <span className="absolute -top-1 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-card bg-foreground" style={{ left: `${mark}%` }} />
      </div>
      <p className="flex justify-between gap-x-3">
        <span data-testid="propr-room-fail">{away(fail.room, "fail")}</span>
        <span data-testid="propr-room-pass">{away(pass.room, "pass")}</span>
      </p>
    </div>
  );
}
