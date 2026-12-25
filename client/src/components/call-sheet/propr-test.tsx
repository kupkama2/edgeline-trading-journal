/** What the pilot would have sent to a Propr account: one line a call, the size at risk or what kept it out. Test mode: nothing is sent. */
import { useQuery } from "@tanstack/react-query";
import { fmtMoney } from "@shared/metrics";
import type { ProprDecision } from "@shared/propr";
import { SideWord, fmtCallTime } from "./record-bits";

interface ProprData {
  on: boolean;
  link: { ok: boolean; text: string } | null;
  size: number;
  decisions: ProprDecision[];
}
const SHOWN = 20;

export default function ProprTest() {
  const { data: d } = useQuery<ProprData>({ queryKey: ["/api/call-sheet/propr"], refetchInterval: 60_000 });
  if (!d?.on) return null;
  return (
    <section className="space-y-1" data-testid="propr-test">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Propr <span className="font-normal normal-case tracking-normal">{fmtMoney(d.size)} · test, nothing sent{d.link ? ` · ${d.link.text}` : ""}</span>
      </h3>
      {d.decisions.slice(0, SHOWN).map((x) => (
        <div key={x.id} className="flex items-center gap-3 px-1 py-1.5 text-sm tabular-nums" data-testid={`propr-row-${x.id}`}>
          <span className="w-16 shrink-0 font-medium">{x.instrument}</span>
          <SideWord side={x.side} />
          <span className="text-[11px] text-muted-foreground">{fmtCallTime(x.at)}</span>
          <span className={`ml-auto ${x.ticket ? "" : "text-muted-foreground"}`}>{x.ticket ? fmtMoney(x.ticket.risk) : x.why}</span>
        </div>
      ))}
    </section>
  );
}
