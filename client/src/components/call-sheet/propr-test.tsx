/**
 * The pilot on a Propr account. Without a key on the server: what it would have sent, one line a call. With one:
 * Test, Start and Stop, the running trades, and what kept the other calls out.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fmtFees, fmtMoney } from "@shared/metrics";
import type { ProprDecision } from "@shared/propr";
import type { LiveTest, LiveTrade, ProprLive } from "@shared/propr-live";
import { apiRequest } from "@/lib/queryClient";
import { SideWord, fmtCallTime, tone } from "./record-bits";

interface ProprData {
  on: boolean;
  link: { ok: boolean; text: string } | null;
  size: number;
  decisions: ProprDecision[];
}
type LiveData = { enabled: false; key: boolean } | { enabled: true; on: boolean; halted: string | null; size: number; test: LiveTest | null; testOther: LiveTest | null; day: number | null; total: number | null; trades: LiveTrade[]; decisions: ProprDecision[]; waiting: NonNullable<ProprLive["waiting"]> };
type Press = "test" | "testOther" | "start" | "stop";
const SHOWN = 20;
const LIVE = ["/api/call-sheet/propr/live"];

/** The server's own words out of a failed request. */
const plain = (e: unknown): string => {
  const raw = String((e as Error)?.message ?? e).replace(/^\d+: /, "");
  return raw.match(/"message":"([^"]+)"/)?.[1] ?? raw;
};

const Row = ({ id, instrument, side, at, cls = "", children }: { id: string; instrument: string; side: string; at: string | number; cls?: string; children: React.ReactNode }) => (
  <div className="flex items-center gap-3 px-1 py-1.5 text-sm tabular-nums" data-testid={`propr-row-${id}`}>
    <span className="w-16 shrink-0 truncate font-medium">{instrument}</span>
    <span className="w-12 shrink-0"><SideWord side={side} /></span>
    <span className="shrink-0 text-[11px] text-muted-foreground">{fmtCallTime(at)}</span>
    <span className={`ml-auto truncate text-right ${cls}`}>{children}</span>
  </div>
);
const Skipped = ({ list }: { list: ProprDecision[] }) => (
  <>
    {list.slice(0, SHOWN).map((x) => (
      <Row key={x.id} id={x.id} instrument={x.instrument} side={x.side} at={x.at} cls={x.ticket ? "" : "text-muted-foreground"}>{x.ticket ? fmtFees(x.ticket.risk) : x.why}</Row>
    ))}
  </>
);
const title = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

/** Where the key is pasted. It goes to the server, is kept encrypted there, and is never shown again. */
function KeyForm() {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await apiRequest("POST", "/api/call-sheet/propr/key", { key: key.trim() });
      setKey("");
      await qc.invalidateQueries({ queryKey: LIVE });
    } catch (x) {
      setErr(plain(x));
    }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2" data-testid="propr-key">
      <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Propr API key" aria-label="Propr API key" className="w-64 rounded border border-border bg-background px-2 py-1 text-xs" data-testid="propr-key-input" />
      <button type="submit" disabled={busy || !key.trim()} className="rounded border border-primary bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50" data-testid="propr-key-save">{busy ? "Checking…" : "Save key"}</button>
      {err && <span className="text-xs text-loss">{err}</span>}
    </form>
  );
}

function Live({ d }: { d: Extract<LiveData, { enabled: true }> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<Press | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const press = async (what: Press) => {
    setBusy(what);
    setErr(null);
    try {
      await apiRequest("POST", "/api/call-sheet/propr/live", { do: what });
    } catch (e) {
      setErr(plain(e));
    }
    await qc.invalidateQueries({ queryKey: LIVE });
    setBusy(null);
  };
  const running = d.trades.some((t) => t.state !== "done");
  const button = (what: Press, name: string, main: boolean) => (
    <button type="button" disabled={!!busy} onClick={() => press(what)} className={`rounded border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${main ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary"}`} data-testid={`propr-${what}`}>
      {busy === what ? `${name}…` : name}
    </button>
  );
  const ready = d.test?.state === "passed";
  const bad = [d.test, d.testOther].find((t) => t?.state === "failed");
  const failed = bad ? bad.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what}: ${s.note}` : s.what)).join(", ") : null;
  return (
    <section className="space-y-1" data-testid="propr-live">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={title}>Propr <span className="font-normal normal-case tracking-normal">{d.size > 0 ? `${fmtFees(d.size)} · ` : ""}{d.on ? "on" : "off"}</span></h3>
        {d.on && d.day != null && <span className="text-xs tabular-nums">Today <b className={tone(d.day)}>{fmtMoney(d.day)}</b></span>}
        {d.total != null && <span className="text-xs tabular-nums">All <b className={tone(d.total)}>{fmtMoney(d.total)}</b></span>}
        <span className="ml-auto flex gap-2">
          {ready && d.testOther?.state !== "passed" && button("testOther", "Test other markets", false)}
          {d.on ? button("stop", "Stop", false) : (
            <>
              {!running && button("test", "Test", !ready)}
              {ready && button("start", "Start", true)}
            </>
          )}
        </span>
      </div>
      {(err ?? d.halted ?? failed) && <p className="text-xs text-loss" data-testid="propr-problem">{err ?? d.halted ?? `Test failed: ${failed}`}</p>}
      {d.trades.slice(0, SHOWN).map((t) => (
        <Row key={t.id} id={t.id} instrument={t.instrument} side={t.ticket.side} at={t.at / 1000} cls={t.state !== "done" || !t.filledAt ? "text-muted-foreground" : tone(t.pnl)}>
          {t.state === "resting" ? "waiting" : t.state === "open" ? "open" : t.filledAt ? fmtMoney(t.pnl ?? 0) : t.how}
        </Row>
      ))}
      {d.waiting.length > 0 && (
        <details>
          <summary className={`${title} cursor-pointer`}>Waiting for price <span className="font-normal">{d.waiting.length}</span></summary>
          {d.waiting.map((w) => (
            <div key={w.id} className="flex items-center gap-3 px-1 py-1.5 text-sm tabular-nums" data-testid={`propr-wait-${w.id}`}>
              <span className="w-16 shrink-0 truncate font-medium">{w.instrument}</span>
              <span className="w-12 shrink-0"><SideWord side={w.side} /></span>
              <span className="ml-auto text-muted-foreground">{w.entry}</span>
            </div>
          ))}
        </details>
      )}
      {d.decisions.length > 0 && (
        <details>
          <summary className={`${title} cursor-pointer`}>Skipped <span className="font-normal">{d.decisions.length}</span></summary>
          <Skipped list={d.decisions} />
        </details>
      )}
      <details>
        <summary className={`${title} cursor-pointer`}>Key</summary>
        <div className="pt-1"><KeyForm /></div>
      </details>
    </section>
  );
}

export default function ProprTest() {
  const live = useQuery<LiveData>({ queryKey: LIVE, refetchInterval: 30_000 }).data;
  const { data: d } = useQuery<ProprData>({ queryKey: ["/api/call-sheet/propr"], refetchInterval: 60_000, enabled: live?.enabled === false });
  if (live?.enabled) return <Live d={live} />;
  if (!d?.on) return null;
  return (
    <section className="space-y-1" data-testid="propr-test">
      <h3 className={title}>
        Propr <span className="font-normal normal-case tracking-normal">{fmtFees(d.size)} · test, nothing sent</span>
      </h3>
      {live && !live.key && <KeyForm />}
      <Skipped list={d.decisions} />
    </section>
  );
}
