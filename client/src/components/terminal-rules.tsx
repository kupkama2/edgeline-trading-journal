/**
 * The rules the server watches, every market: one line each (market, what, the one figure), the marker its side.
 * A click opens the rule: its settings, what it did, and the stop. A rule that ended in the last hour stays, faint,
 * with what happened; older ones (two days) fold away.
 */
import { useState } from "react";
import { useRules, usePatchFib, useStopRule, type RuleView } from "@/lib/terminal-rules";
import { fibUp } from "@shared/terminal-rules";
import { fmtAmount } from "@shared/metrics";
import { useToast } from "@/hooks/use-toast";

/** Long green, short red, by the order the rule moves or places; a rule with no side has a plain marker. */
function sideOf(r: RuleView): boolean | null {
  if (r.kind === "pegged_order") return !!r.params?.long;
  if (r.kind === "when") {
    const place = (r.params?.then ?? []).find((a: any) => a.place);
    if (place) return !!place.place.long;
  }
  return null;
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

export function TerminalRules({ coin }: { coin: string }) {
  const q = useRules();
  const [open, setOpen] = useState<number | null>(null);
  const rules = [...(q.data?.rules ?? [])].sort((a, b) => Number(b.status === "live") - Number(a.status === "live") || Number(b.coin === coin) - Number(a.coin === coin) || b.id - a.id);
  const [ended, setEnded] = useState(false);
  const live = rules.filter(r => r.status === "live");
  // One that has just ended, or is open, does not vanish from under the reader.
  const shown = ended ? rules : rules.filter((r) => r.status === "live" || r.id === open || Date.now() - Date.parse(r.endedAt ?? "") < 3_600_000);
  if (!rules.length) return null;
  return (
    <div className="border-t border-border/60 bg-card py-1.5" data-testid="terminal-rules">
      <div className="flex items-baseline gap-2 px-3 py-1 text-[12px]">
        <span className="font-medium">Rules</span><span className="text-muted-foreground">{live.length} live</span>
        <span
          className="ml-auto text-[11px] text-muted-foreground"
          title="Rules run on the server. On the free plan it sleeps after about 15 minutes without a visit, and a rule does nothing while it sleeps: a fib catches up on waking (up to a day back), a cancel or a re-price acts on price then."
          data-testid="rules-asleep-note"
        >
          server sleeps when idle
        </span>
      </div>
      {shown.map((r) => {
        const side = sideOf(r);
        return (
          <div key={r.id}>
            <button
              type="button"
              aria-expanded={open === r.id}
              onClick={() => setOpen(open === r.id ? null : r.id)}
              className={`grid w-full grid-cols-[3px_minmax(0,1fr)] items-center gap-2 px-3 py-1.5 text-left tabular-nums text-[12px] transition-colors hover:bg-secondary/60 ${open === r.id ? "bg-secondary" : ""} ${r.status === "live" ? "" : "text-muted-foreground"}`}
              data-testid={`rule-${r.id}`}
            >
              <span className={`h-4 rounded-sm ${side == null ? "bg-border" : side ? "bg-gain" : "bg-loss"}`} />
              <span className="break-words">{r.line}</span>
            </button>
            {open === r.id && <RulePage r={r} onClose={() => setOpen(null)} />}
          </div>
        );
      })}
      {(ended || rules.length > shown.length) && <button type="button" className="w-full px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-secondary/60 hover:text-foreground" aria-expanded={ended} onClick={() => setEnded(!ended)}>
        {ended ? "Hide" : "Show"} ended rules · {ended ? rules.length - live.length : rules.length - shown.length}
      </button>}
    </div>
  );
}

/** One rule opened: its settings and what it did, and the stop (asked twice). */
function RulePage({ r, onClose }: { r: RuleView; onClose: () => void }) {
  const stop = useStopRule();
  const patch = usePatchFib();
  const { toast } = useToast();
  const [sure, setSure] = useState(false);
  const live = r.status === "live";
  const row = (k: string, v: string) => (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-mono">{v}</span>
    </div>
  );
  return (
    <div className="space-y-1 border-y border-border/40 bg-background/40 px-3 py-2 text-[12px]" data-testid={`rule-page-${r.id}`}>
      {r.kind === "fib" && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!r.params?.follow}
            disabled={!live || patch.isPending}
            onChange={(e) => patch.mutate({ id: r.id, follow: e.target.checked })}
            data-testid="rule-fib-follow"
          />
          follow the {fibUp(r.state) ? "high" : "low"}
        </label>
      )}
      {r.kind === "fib_alert" && r.params?.text && row("note", r.params.text)}
      {r.kind === "pegged_order" && (
        <>
          {r.state?.stop != null && row("stop", String(r.state.stop))}
          {r.state?.target != null && row("target", String(r.state.target))}
          {r.params?.risk != null && row("risk", fmtAmount(r.params.risk))}
          {r.params?.voidAt != null && row("off if", `${r.params.voidAbove ? "above" : "below"} ${r.params.voidAt}`)}
          {r.params?.expires != null && row("until", when(new Date(r.params.expires).toISOString()))}
          {live && r.state?.held && row("now", r.state.held)}
        </>
      )}
      {row("armed", when(r.armedAt))}
      {r.firedAt && row("fired", when(r.firedAt))}
      {r.note && row(live ? "last" : "ended", r.note)}
      {live && (
        <button
          type="button"
          disabled={stop.isPending}
          onClick={() => {
            if (!sure) return setSure(true);
            stop
              .mutateAsync(r.id)
              .then(onClose)
              .catch((err) => toast({ title: "Not stopped", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" }));
          }}
          className={`mt-1 rounded px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 text-white" : "bg-secondary hover:bg-secondary/70"}`}
          data-testid="rule-stop"
        >
          {sure ? (r.kind === "pegged_order" ? "Confirm: stop following (the order stays)" : r.kind === "fib" ? "Confirm: stop, with its alerts and pegs" : "Confirm: stop") : "Stop rule"}
        </button>
      )}
    </div>
  );
}
