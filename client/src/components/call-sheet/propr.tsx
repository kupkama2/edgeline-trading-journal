/**
 * The Propr account. Without a key on the server: what it would have sent, one line a call. With one: where the
 * account stands against its limits, its trades with the chart of each, Test, Start and Stop.
 */
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { levelEdit } from "@shared/loose-number";
import { fmtFees, fmtMoney } from "@shared/metrics";
import { coachName } from "@shared/call-sheet-view";
import { CONF_BANDS, callConfidence, confidenceSays } from "@shared/pilot";
import type { ProprDecision } from "@shared/propr";
import { PROPR_RULES, cutSeen, cutWaits, fillCost, fillTally, liveCurve, livePollMs, scaleWanted, stopRisk, type PaperTrade, type LivePosition, type LiveTest, type LiveTrade, type ProprLive } from "@shared/propr-live";
import { EquityCurve } from "@/components/equity-curve";
import { SymbolIcon } from "@/components/symbol-icon";
import { coachColor } from "@/lib/call-sheet";
import { apiRequest } from "@/lib/queryClient";
import { ConfMark, SideWord, fmtCallTime, rText, tone } from "./record-bits";
import { TradeUnfold, type SectionProps } from "./traders";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));

interface ProprData {
  on: boolean;
  link: { ok: boolean; text: string } | null;
  size: number;
  decisions: ProprDecision[];
}
type LiveData = { enabled: false; key: boolean } | { enabled: true; on: boolean; halted: string | null; size: number; test: LiveTest | null; testOther: LiveTest | null; day: number | null; total: number | null; at: number | null; positions: LivePosition[]; trades: LiveTrade[]; decisions: ProprDecision[]; waiting: NonNullable<ProprLive["waiting"]>; scale?: Record<string, number>; paper?: Record<string, PaperTrade> };
type Press = "test" | "testOther" | "start" | "stop";
type Waiting = NonNullable<ProprLive["waiting"]>[number];
const SHOWN = 20;
const LIVE = ["/api/call-sheet/propr/live"];

/** When a button here was last pressed (ms): the page asks sooner for a while after (livePollMs). */
let pressedAt = 0;
/** The server's own words out of a failed request. One that got no answer may have been carried out all the same. */
const plain = (e: unknown): string => {
  if (e instanceof TypeError) return "No answer. It may have gone through.";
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
function KeyForm({ saved }: { saved?: boolean }) {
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
      <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? "New Propr API key" : "Propr API key"} aria-label="Propr API key" className="w-64 rounded border border-border bg-background px-2 py-1 text-xs" data-testid="propr-key-input" />
      <button type="submit" disabled={busy || !key.trim()} className="rounded border border-primary bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50" data-testid="propr-key-save">{busy ? "Checking…" : "Save key"}</button>
      {err && <span className="text-xs text-loss">{err}</span>}
    </form>
  );
}

/** How much of a limit is used, or of the target reached. */
function Meter({ what, title: hint, value, end, good }: { what: string; title: string; value: number; end: number; good?: boolean }) {
  const used = Math.min(1, Math.max(0, (good ? value : -value) / end));
  return (
    <div className="min-w-0 space-y-2" title={hint} data-testid={`propr-meter-${what.toLowerCase()}`}>
      <p className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {what}
        <span className="ml-auto tabular-nums"><b className={`text-sm ${tone(value)}`}>{fmtMoney(value)}</b> / {fmtFees(end)}</span>
      </p>
      <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className={`h-full rounded-full ${good ? "bg-gain" : "bg-loss"}`} style={{ width: `${used * 100}%` }} />
      </div>
    </div>
  );
}

/** A call not sent yet: who, what, which way, what it waits for. Its own page a click away. */
function WaitRow({ w, sheet, go }: { w: Waiting; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const [shown, setShown] = useState(false);
  const call = sheet.ctx.trades.find((x) => x.id === w.id);
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => !x)} aria-expanded={shown} className="flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50" data-testid={`propr-wait-${w.id}`}>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(sheet.ctx, w.source) }} />
        <span className="w-28 truncate text-muted-foreground max-sm:hidden">{coachName(sheet.ctx, w.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={w.instrument} size={14} />{w.instrument}</b>
        <span className="w-12"><SideWord side={w.side} /></span>
        <ConfMark c={call && callConfidence(call)} className="w-14 max-sm:hidden" />
        <span className="w-24 text-right">{w.entry}</span>
        <span className="ml-auto text-[11px] text-muted-foreground" title={w.cond ? "What it waits for" : w.off != null ? "How far price is from the entry. The order goes out within 10%." : "Its market is closed or not switched on"}>
          {w.cond ?? (w.off != null ? `${(w.off * 100).toFixed(1)}% away` : "market closed")}
        </span>
      </button>
      {shown && call && <TradeUnfold ctx={sheet.ctx} t={call} go={go} ours />}
    </div>
  );
}

/** A trade's rating as it stands now, the owner's review counted; as it was when taken for a call no longer on the sheet. */
const confOf = (sheet: SectionProps["sheet"], t: LiveTrade) => {
  const call = sheet.ctx.trades.find((x) => x.id === t.id);
  return call ? callConfidence(call) : t.conf;
};

/** One trade, its chart a click away. */
function TradeRow({ t, pos, paper, scale, sheet, go }: { t: LiveTrade; pos?: LivePosition; paper?: PaperTrade; scale: number; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const [shown, setShown] = useState(false);
  const pnl = t.state === "open" ? pos?.pnl ?? null : t.filledAt ? t.pnl ?? 0 : null;
  const gap = t.gap ?? 0;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stopNow = t.mine?.stop ?? t.stop;
  const targetNow = t.mine?.target ?? t.ticket.target;
  // What he typed; null while a box is untouched, which then shows the level in force, the coach's changes included.
  const [stop, setStop] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const send = async (body: object) => {
    setBusy(true);
    setErr(null);
    pressedAt = Date.now();
    const ok = await apiRequest("POST", "/api/call-sheet/propr/live", { ...body, id: t.id }).then(
      () => true,
      (e) => (setErr(plain(e)), false),
    );
    await qc.invalidateQueries({ queryKey: LIVE });
    setBusy(false);
    return ok;
  };
  /** One name for a half taken off, kept until the server has answered or the record shows it: pressed again before that, it is the same half. */
  const cutKey = useRef<string | null>(null);
  const cutLost = useRef(false);
  useEffect(() => {
    if (!cutSeen(t, cutKey.current)) return;
    cutKey.current = null;
    cutLost.current = false;
    setErr(null);
  }, [t]);
  const cut = async () => {
    const key = (cutKey.current ??= crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    setBusy(true);
    setErr(null);
    pressedAt = Date.now();
    try {
      await apiRequest("POST", "/api/call-sheet/propr/live", { do: "cut", pct: 50, key, id: t.id });
      cutKey.current = null;
      cutLost.current = false;
    } catch (e) {
      // The page saw the half in the record while its answer was still out: nothing is left to say, and the next press is another.
      if (cutKey.current) {
        // A plain no ends it, unless an earlier try got no answer. Silence, or a server's own fault, does not: the half may be in the record.
        if (!/^4\d\d: /.test(String((e as Error)?.message))) cutLost.current = true;
        else if (!cutLost.current) cutKey.current = null;
        setErr(plain(e));
      }
    }
    await qc.invalidateQueries({ queryKey: LIVE });
    setBusy(false);
  };
  const quit = () => send({ do: "close" });
  /** Only what was changed is sent; an emptied field takes the owner's own away. */
  const edit = () => {
    setErr(null);
    const body = {
      stop: stop == null ? undefined : levelEdit(stop, stopNow, t.mine?.stop, stopNow),
      target: target == null ? undefined : levelEdit(target, targetNow, t.mine?.target, targetNow ?? stopNow),
    };
    if (Number.isNaN(body.stop) || Number.isNaN(body.target)) return setErr(`${Number.isNaN(body.stop) ? "Stop" : "Target"} is not a price near this trade.`);
    // Only what was sent: something typed while it was on its way stays.
    const done = () => (setStop((x) => (x === stop ? null : x)), setTarget((x) => (x === target ? null : x)));
    if (body.stop === undefined && body.target === undefined) return done();
    void send({ do: "edit", ...body }).then((ok) => ok && done());
  };
  const field = "w-24 rounded border border-border bg-background px-2 py-1 text-right text-xs tabular-nums text-foreground";
  const call = t.id.startsWith("lv:") ? undefined : sheet.ctx.trades.find((x) => x.id === t.id);
  const conf = call ? callConfidence(call) : t.conf;
  const from = (t.filledAt ?? t.at) / 1000;
  const fillLine = t.fill != null && (
            <span className="mr-auto tabular-nums" title="Where it was filled, against the coach's entry (in this market's prices) and the paper pilot's" data-testid={`propr-fill-${t.id}`}>
              Fill {t.fill} · coach {Number((t.plan.entry - gap).toPrecision(6))} · <b className={tone(-(fillCost(t) ?? 0))}>{rText(-(fillCost(t) ?? 0))}</b>
              {paper ? ` · paper ${Number((paper.entry - gap).toPrecision(6))}${paper.r != null ? ` (${rText(paper.r)})` : ""}` : ""}
            </span>
  );
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => !x)} aria-expanded={shown} className="flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50" data-testid={`propr-row-${t.id}`}>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(sheet.ctx, t.source) }} />
        <span className="w-28 truncate text-muted-foreground max-sm:hidden">{coachName(sheet.ctx, t.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={t.instrument} size={14} />{t.instrument}</b>
        <span className="w-12"><SideWord side={t.ticket.side} /></span>
        <ConfMark c={conf} className="w-14 max-sm:hidden" />
        <span className="w-16 text-right text-muted-foreground" title={t.state === "done" ? "What it risked" : "At risk to the stop in force, fees included"} data-testid={`propr-risk-${t.id}`}>
          {fmtFees(t.state === "open" ? stopRisk(t, pos?.qty) : t.ticket.risk)}
        </span>
        <b className={`w-24 text-right ${tone(pnl)}`}>{pnl == null ? "–" : fmtMoney(pnl)}</b>
        <span className={`w-16 text-right ${tone(pnl)}`}>{pnl != null && t.ticket.risk > 0 ? rText(pnl / t.ticket.risk) : ""}</span>
        <span className="ml-auto text-[11px] text-muted-foreground max-sm:hidden">{fmtCallTime((t.closedAt ?? t.filledAt ?? t.at) / 1000)}</span>
      </button>
      {shown && t.state === "done" && fillLine && <p className="flex px-1 pt-2 text-xs text-muted-foreground">{fillLine}</p>}
      {shown && t.state !== "done" && (
        <p className="flex flex-wrap items-center justify-end gap-2 px-1 pt-2 text-xs text-muted-foreground">
          {err && <span className="mr-auto text-loss">{err}</span>}
          {!err && fillLine}
          {!t.quit && t.state === "resting" && !t.id.startsWith("lv:") && (
            <span className="flex items-center gap-1" title="This order's risk, against the usual size. It is sent again at that size, within the limits.">
              Risk
              {[0.5, 1, 2].map((x) => (
                <button key={x} type="button" disabled={busy} aria-pressed={scale === x} onClick={() => send({ do: "scale", x })} className={`rounded border px-1.5 py-0.5 font-medium ${scale === x ? "border-primary bg-secondary text-foreground" : "border-border hover:text-foreground"}`} data-testid={`propr-scale-${x}-${t.id}`}>
                  {x === 0.5 ? "½" : `${x}×`}
                </button>
              ))}
            </span>
          )}
          {!t.quit && cutWaits(t) && <span data-testid={`propr-cutting-${t.id}`}>Taking half off…</span>}
          {!t.quit && t.state === "open" && !cutWaits(t) && (
            <button type="button" disabled={busy} onClick={cut} className="rounded border border-border px-2.5 py-1 font-medium text-foreground hover:bg-secondary disabled:opacity-50" title="Sells half of what is on, at the market" data-testid={`propr-cut-${t.id}`}>
              Take half off
            </button>
          )}
          {!t.quit && (
            <>
              <label className="flex items-center gap-1.5" title="Your own stop on Propr, in this market's prices. Nearer only: never farther than the one the trade was sized to. Empty goes back to the coach's.">
                Stop <input value={stop ?? String(stopNow)} onChange={(e) => setStop(e.target.value)} inputMode="decimal" className={`${field} ${t.mine?.stop != null ? "border-sky-500/60" : ""}`} data-testid={`propr-stop-${t.id}`} />
              </label>
              <label className="flex items-center gap-1.5" title="Your own target on Propr, in this market's prices">
                Target <input value={target ?? (targetNow == null ? "" : String(targetNow))} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className={`${field} ${t.mine?.target != null ? "border-sky-500/60" : ""}`} data-testid={`propr-target-${t.id}`} />
              </label>
              <button type="button" disabled={busy} onClick={edit} className="rounded border border-primary bg-primary px-2.5 py-1 font-medium text-primary-foreground disabled:opacity-50" data-testid={`propr-edit-${t.id}`}>Set</button>
            </>
          )}
          {t.quit ? "Closing…" : (
            <button type="button" disabled={busy} onClick={quit} className="rounded border border-border px-2.5 py-1 font-medium text-foreground hover:bg-secondary disabled:opacity-50" title={t.state === "open" ? "Close the position at the market" : "Cancel the order. The call is not taken again."} data-testid={`propr-close-${t.id}`}>
              {t.state === "open" ? "Close trade" : "Cancel order"}
            </button>
          )}
        </p>
      )}
      {shown && call && <TradeUnfold ctx={sheet.ctx} t={call} go={go} ours={t.state === "open" && t.fill != null ? { from: t.filledAt ?? t.at, entry: t.fill + gap, stop: stopNow + gap, target: targetNow == null ? null : targetNow + gap } : true} />}
      {shown && !call && (
        <div className="space-y-2 pb-3">
          <Suspense fallback={<div style={{ height: 420 }} className="rounded-md border border-dashed border-border" />}>
            <TradeTerminalChart
              symbol={t.instrument}
              levels={[]}
              height={420}
              from={from}
              position={{ from, to: t.closedAt ? t.closedAt / 1000 : null, entry: t.ticket.entry + gap, stop: (t.state === "done" ? t.ticket.stop : t.stop) + gap, target: t.ticket.target == null ? null : t.ticket.target + gap }}
              fallback={<p className="px-1 text-xs text-muted-foreground">No chart for this market.</p>}
              testId="propr-chart"
            />
          </Suspense>
          <p className="flex justify-between px-1 text-xs text-muted-foreground">
            <span>{[t.state === "done" ? t.how : "", conf ? confidenceSays(conf) : ""].filter(Boolean).join(" · ")}</span>
            <button type="button" onClick={() => (t.id.startsWith("lv:") ? go("symbols", t.instrument) : go("traders", `trade:${t.id}`))} className="text-sky-400 underline-offset-2 hover:underline">
              {t.id.startsWith("lv:") ? "The level's market →" : "The coach's trade →"}
            </button>
          </p>
        </div>
      )}
    </div>
  );
}

function Live({ d, unread, sheet, go }: { d: Extract<LiveData, { enabled: true }>; unread: boolean; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<Press | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const press = async (what: Press) => {
    setBusy(what);
    setErr(null);
    pressedAt = Date.now();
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
    <button type="button" disabled={!!busy} onClick={() => press(what)} className={`rounded-md border px-3 py-2 text-xs font-medium disabled:opacity-50 ${main ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary"}`} data-testid={`propr-${what}`}>
      {busy === what ? `${name}…` : name}
    </button>
  );
  const ready = d.test?.state === "passed";
  const bad = [d.test, d.testOther].find((t) => t?.state === "failed");
  const failed = bad ? bad.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what}: ${s.note}` : s.what)).join(", ") : null;
  const posOf = (t: LiveTrade) => d.positions.find((p) => p.id === t.positionId) ?? d.positions.find((p) => p.coin === t.ticket.coin && p.side === t.ticket.side);
  const open = d.trades.filter((t) => t.state === "open");
  const resting = d.trades.filter((t) => t.state === "resting");
  const done = d.trades.filter((t) => t.state === "done" && t.filledAt);
  const mine = new Set(open.map((t) => posOf(t)?.id));
  const others = d.positions.filter((p) => !mine.has(p.id));
  const wins = done.filter((t) => (t.pnl ?? 0) > 0).length;
  const fills = fillTally(d.trades, d.paper ?? {});
  const curve = liveCurve(d.trades);
  // What the closed trades made by how sure the call was: tracked, to see whether the worked-out ones earn their place.
  const bands = CONF_BANDS.map((b, i) => {
    const list = done.filter((t) => {
      const c = confOf(sheet, t);
      return c && c.score >= b.from && (i === 0 || c.score < CONF_BANDS[i - 1].from);
    });
    return { ...b, n: list.length, wins: list.filter((t) => (t.pnl ?? 0) > 0).length, pnl: list.reduce((s, t) => s + (t.pnl ?? 0), 0), r: list.reduce((s, t) => s + (t.ticket.risk > 0 ? (t.pnl ?? 0) / t.ticket.risk : 0), 0) };
  }).filter((b) => b.n > 0);
  // Not fresh: the sender has not read the account for five minutes, or the page's last question got no answer.
  const old = d.at != null && (unread || Date.now() - d.at > 5 * 60_000);
  const group = (name: string, list: LiveTrade[], extra?: React.ReactNode) =>
    (list.length > 0 || extra) && (
      <section className="space-y-1">
        <h3 className={title}>{name}</h3>
        <div>{list.map((t) => <TradeRow key={t.id} t={t} pos={posOf(t)} paper={d.paper?.[t.id]} scale={scaleWanted(t, d.scale)} sheet={sheet} go={go} />)}{extra}</div>
      </section>
    );
  return (
    <section className="space-y-5" data-testid="propr-live">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={title}>Account <span className="font-normal normal-case tracking-normal">{d.size > 0 ? `${fmtFees(d.size)} · ` : ""}{d.on ? "on" : "off"}</span></h3>
        {old && <span className="text-xs text-amber-500">read {fmtCallTime(d.at! / 1000)}</span>}
        <span className="ml-auto flex flex-wrap justify-end gap-2">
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
      {d.size > 0 && d.total != null && (
        <div className="space-y-4 rounded-xl border border-card-border bg-card p-4 shadow-sm">
          <div className="grid items-end gap-x-6 gap-y-4 md:grid-cols-[auto_repeat(3,minmax(0,1fr))]">
            <p className="flex flex-col">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Equity</span>
              <b className="text-2xl tracking-tight tabular-nums" data-testid="propr-equity">{fmtFees(d.size + d.total)}</b>
            </p>
            <Meter what="Today" title="From midnight UTC, open trades included. Propr ends the account at this loss." value={d.day ?? 0} end={PROPR_RULES.day * d.size} />
            <Meter what="Total" title="Propr ends the account at this loss" value={d.total} end={PROPR_RULES.total * d.size} />
            <Meter what="Target" title="Passes the challenge" value={d.total} end={PROPR_RULES.target * d.size} good />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-3 text-xs tabular-nums text-muted-foreground">
            <span title="Lost if every open stop is hit">At risk <b className="text-foreground">{fmtFees(open.reduce((s, t) => s + stopRisk(t, posOf(t)?.qty), 0))}</b></span>
            {done.length > 0 && <span title="Winning trades of those closed">Won <b className="text-foreground">{wins}/{done.length}</b></span>}
            {fills.cost != null && <span title={`What the fills cost against the coaches' own entries, on average over ${fills.n} filled trades. Negative is a better price than his.`} data-testid="propr-fill-cost">Fills <b className="text-foreground">{rText(-fills.cost)}</b></span>}
            {fills.both > 0 && <span title={`The same ${fills.both} closed trades here and on the paper pilot`} data-testid="propr-vs-paper">Live <b className={tone(fills.live)}>{rText(fills.live)}</b> · paper <b className={tone(fills.paper)}>{rText(fills.paper)}</b></span>}
          </div>
          {curve.length > 1 && <EquityCurve points={curve} />}
          {bands.length > 0 && (
            <div className="space-y-1" data-testid="propr-bands">
              {bands.map((b) => (
                <div key={b.name} className="flex items-baseline gap-4 text-sm tabular-nums">
                  <span className={`${title} w-20`} title={`Closed trades with a confidence of ${b.from} or more when taken`}>{b.name}</span>
                  <b className={`w-20 text-right ${tone(b.pnl)}`}>{fmtMoney(b.pnl)}</b>
                  <span className={`w-16 text-right ${tone(b.r)}`}>{rText(b.r)}</span>
                  <span className="w-12 text-right text-muted-foreground">{b.wins}/{b.n}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {group("Open", open, others.length > 0 && others.map((p) => (
        <div key={p.id} className="flex items-center gap-3 border-b border-border/50 px-1 py-1.5 text-sm tabular-nums" title="Not opened by Edgeline" data-testid={`propr-other-${p.id}`}>
          <span className="h-4 w-0.5 shrink-0 rounded bg-border" />
          <span className="w-28 truncate text-muted-foreground max-sm:hidden">By hand</span>
          <b className="w-24 truncate"><SymbolIcon symbol={p.coin.replace(/^xyz:/, "")} size={14} />{p.coin.replace(/^xyz:/, "")}</b>
          <span className="w-12"><SideWord side={p.side} /></span>
          <b className={`w-24 text-right ${tone(p.pnl)}`}>{fmtMoney(p.pnl)}</b>
        </div>
      )))}
      {group("Orders", resting)}
      {group("Closed", done)}
      {d.waiting.length > 0 && (
        <details>
          <summary className={`${title} cursor-pointer`}>Waiting <span className="font-normal">{d.waiting.length}</span></summary>
          {d.waiting.map((w) => <WaitRow key={w.id} w={w} sheet={sheet} go={go} />)}
        </details>
      )}
      {d.decisions.length > 0 && (
        <details>
          <summary className={`${title} cursor-pointer`}>Skipped <span className="font-normal">{d.decisions.length}</span></summary>
          <Skipped list={d.decisions} />
        </details>
      )}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">Key connected · change</summary>
        <div className="pt-1"><KeyForm saved /></div>
      </details>
    </section>
  );
}

export default function ProprSection({ sheet, go }: SectionProps) {
  // Asked again at once when the tab is looked at again or the line comes back: what it shows may be an hour old.
  const q = useQuery<LiveData>({ queryKey: LIVE, refetchInterval: (query) => livePollMs(query.state.data?.enabled ? query.state.data : null, pressedAt, Date.now()), refetchOnWindowFocus: "always", refetchOnReconnect: "always" });
  const live = q.data;
  const { data: d } = useQuery<ProprData>({ queryKey: ["/api/call-sheet/propr"], refetchInterval: 60_000, enabled: live?.enabled === false });
  if (live?.enabled) return <Live d={live} unread={q.isError || q.isPaused} sheet={sheet} go={go} />;
  if (!d?.on) return <p className="text-sm text-muted-foreground">{live || q.isError ? "Propr is off." : "Loading…"}</p>;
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
