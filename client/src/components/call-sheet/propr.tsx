import { downColor, upColor } from "@/lib/chart-theme";
import { TradeExpansion } from "@/components/trade-expansion";
import { TradeLine, tradeButton, tradeGrid } from "@/components/trade-line";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { useLayout } from "@/lib/layout";
/**
 * The Propr account. Without a key on the server: what it would have sent, one line a call. With one: where the
 * account stands against its limits, its trades with the chart of each, Test, Start and Stop.
 */
import { Suspense, lazy, memo, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { levelEdit, parseTypedNumber } from "@shared/loose-number";
import { fmtAmount, fmtFees, fmtMoney } from "@shared/metrics";
import { useOrderMids } from "@/lib/order-mids";
import { coachName, lastPrice } from "@shared/call-sheet-view";
import { CONF_BANDS, callConfidence, confidenceSays } from "@shared/pilot";
import type { ProprDecision } from "@shared/propr";
import { deskRisk, managedPosition, ownRisk, riskText, type ManagedPosition } from "@/lib/propr-position";
import { cutSeen, cutWaits, fillCost, fillTally, liveCurve, livePart, livePollMs, scaleWanted, severalOn, type PaperTrade, type LivePosition, type LiveTest, type LiveTrade, type ProprLive } from "@shared/propr-live";
import { isHand, shortCoin, type Desk, type DeskAct, type DeskOrder, type DeskPosition } from "@shared/propr-desk";
import { hlWire } from "@shared/hl-orders";
import { CALL_LINKS, PROPR_DESK, PROPR_LIVE, ProprAct, lastPress, plain, useProprSend } from "@/components/propr-act";
import { ChallengeRange } from "@/components/challenge-range";
import { OwnitPanel } from "@/components/ownit-follow";
import { EquityCurve } from "@/components/equity-curve";
import { SymbolIcon } from "@/components/symbol-icon";
import { coachColor } from "@/lib/call-sheet";
import { usePublicMode } from "@/lib/public-mode";
import { apiRequest } from "@/lib/queryClient";
import { ConfMark, SideWord, fmtCallTime, grouped, rText, tone } from "./record-bits";
import { TradeUnfold, type SectionProps } from "./traders";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));

interface ProprData {
  on: boolean;
  link: { ok: boolean; text: string } | null;
  size: number;
  decisions: ProprDecision[];
}
export type LiveData = { enabled: false; key: boolean } | { enabled: true; on: boolean; halted: string | null; size: number; test: LiveTest | null; testOther: LiveTest | null; testBoth?: LiveTest | null; day: number | null; total: number | null; at: number | null; positions: LivePosition[]; trades: LiveTrade[]; decisions: ProprDecision[]; waiting: NonNullable<ProprLive["waiting"]>; scale?: Record<string, number>; coach?: Record<string, number>; paper?: Record<string, PaperTrade> };
type Press = "test" | "testOther" | "testBoth" | "start" | "stop";
type Waiting = NonNullable<ProprLive["waiting"]>[number];
const SHOWN = 20;
const LIVE = PROPR_LIVE;
/** Where a row's presses go, and what is read again after one. */
const ON_PROPR = { url: "/api/call-sheet/propr/live", key: PROPR_LIVE };

const Row = ({ id, coach, instrument, side, at, cls = "", children }: { id: string; coach: string | null; instrument: string; side: string; at: string | number; cls?: string; children: React.ReactNode }) => (
  <div className="flex items-center gap-3 px-1 py-1.5 text-sm tabular-nums" data-testid={`propr-row-${id}`}>
    {coach != null && <span className="w-28 shrink-0 truncate text-muted-foreground max-sm:hidden">{coach}</span>}
    <span className="w-16 shrink-0 truncate font-medium">{instrument}</span>
    <span className="w-12 shrink-0"><SideWord side={side} /></span>
    <span className="shrink-0 text-[11px] text-muted-foreground">{fmtCallTime(at)}</span>
    <span className={`ml-auto truncate text-right ${cls}`}>{children}</span>
  </div>
);
/** A call not taken, or what would have been sent for it, and why. Its call a click away, where the sheet still has it. */
function SkipRow({ x, sheet, go }: { x: ProprDecision; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const [shown, setShown] = useState(false);
  const focus = useLayout().version === "v5";
  const call = sheet.ctx.trades.find((t) => t.id === x.id);
  const row = <Row id={x.id} coach={focus ? coachName(sheet.ctx, x.source) : null} instrument={x.instrument} side={x.side} at={x.at} cls={x.ticket ? "" : "text-muted-foreground"}>{x.ticket ? fmtFees(x.ticket.risk) : x.why}</Row>;
  if (!focus || !call) return row;
  return (
    <div>
      <button type="button" onClick={() => setShown((v) => !v)} aria-expanded={shown} className="block w-full text-left hover:bg-secondary/50">{row}</button>
      {shown && <TradeExpansion symbol={x.instrument} onClose={() => setShown(false)}>
        <TradeUnfold ctx={sheet.ctx} t={call} go={go} ours />
      </TradeExpansion>}
    </div>
  );
}
export const Skipped = ({ list, sheet, go }: { list: ProprDecision[]; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) => <>{list.slice(0, SHOWN).map((x) => <SkipRow key={x.id} x={x} sheet={sheet} go={go} />)}</>;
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

/** A call not sent yet: who, what, which way, what it waits for. Its own page a click away. */
export function WaitRow({ w, sheet, go, start = false }: { /** Opened from the start: a call linked to it. */ start?: boolean; w: Waiting; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const [shown, setShown] = useState(start);
  const focus = useLayout().version === "v5";
  const call = sheet.ctx.trades.find((x) => x.id === w.id);
  // The last candle of a closed market is not a price now.
  const mark = w.off == null && !w.cond ? null : lastPrice(sheet.ctx.candles, w.instrument);
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => !x)} aria-expanded={shown} className={`flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50 ${focus ? "flex-wrap" : ""}`} data-testid={`propr-wait-${w.id}`}>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(sheet.ctx, w.source) }} />
        <span className="w-28 truncate text-muted-foreground max-sm:hidden">{coachName(sheet.ctx, w.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={w.instrument} size={14} />{w.instrument}</b>
        <span className="w-12"><SideWord side={w.side} /></span>
        <ConfMark c={call && callConfidence(call)} className="w-14 max-sm:hidden" />
        {focus ? <>
          <span className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full">
            <TradeRange order={w.entry} mark={mark} stop={call?.stop} target={call?.target} short={w.side === "short"} />
          </span>
          {mark != null && <EntryGap entry={w.entry} mark={mark} />}
        </> : <span className="w-24 text-right">{w.entry}</span>}
        {(!focus || w.cond || mark == null) && <span className="ml-auto text-[11px] text-muted-foreground" title={w.cond ? "What it waits for" : w.off != null ? "How far price is from the entry. The order goes out within 10%." : "Its market is closed or not switched on"}>
          {(w.cond && grouped(w.cond)) ?? (w.off != null ? `${(w.off * 100).toFixed(1)}% away` : "market closed")}
        </span>}
      </button>
      {shown && call && <TradeExpansion symbol={w.instrument} onClose={() => setShown(false)}>
        <TradeUnfold ctx={sheet.ctx} t={call} go={go} ours />
      </TradeExpansion>}
    </div>
  );
}

const field = "w-24 rounded border border-border bg-background px-2 py-1 text-right text-xs tabular-nums text-foreground";
const plainButton = "rounded border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-secondary disabled:opacity-50";
const mainButton = "rounded border border-primary bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50";

/** A line of the account nobody follows: placed by hand, or left behind. Its controls a click away. */
function HandRow({ id, coin, side, what, pnl, children, position, order }: { position?: DeskPosition; order?: DeskOrder; id: string; coin: string; side: string; what: string; pnl?: number; children: React.ReactNode }) {
  const focus = useLayout().version === "v5";
  const [shown, setShown] = useState(false);
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => !x)} aria-expanded={shown} className={focus ? tradeButton : "flex w-full items-center gap-3 px-1 py-1.5 text-left text-sm tabular-nums hover:bg-secondary/50"} title="Not followed by Edgeline" data-testid={`propr-other-${id}`}>
        {focus ? <TradeLine symbol={shortCoin(coin)} side={side} source="By hand"
          range={position && <TradeRange entry={position.entry} mark={position.mark} stop={position.stop} target={position.target} short={side === "short"} />}
          amount={pnl != null ? <b className={tone(pnl)}>{fmtMoney(pnl)}</b> : "—"}
          result={<span className={what === "no stop" ? "text-loss" : "text-xs text-muted-foreground"}>{what || "—"}</span>}
        /> : <>
        <span className="h-4 w-0.5 shrink-0 rounded bg-border" />
        <span className="w-28 truncate text-muted-foreground max-sm:hidden">By hand</span>
        <b className="w-24 truncate"><SymbolIcon symbol={shortCoin(coin)} size={14} />{shortCoin(coin)}</b>
        <span className="w-12"><SideWord side={side} /></span>
        {pnl != null && <b className={`w-24 text-right ${tone(pnl)}`}>{fmtMoney(pnl)}</b>}
        <span className="ml-auto text-muted-foreground">{what}</span>
        </>}
      </button>
      {shown && <TradeExpansion symbol={shortCoin(coin)} onClose={() => setShown(false)}>
        {focus && (position || order) && <Suspense fallback={<div className="h-96 animate-pulse bg-secondary" />}>
          <TradeTerminalChart symbol={coin} height={420} testId="propr-manual-chart"
            levels={[
              ...(position ? [{price:position.entry, title:"Entry", color:"#94a3b8", keep:true}] : []),
              ...(position?.stop ? [{price:position.stop, title:"Stop", color:downColor(), keep:true}] : []),
              ...(position?.target ? [{price:position.target, title:"Target", color:upColor(), keep:true}] : []),
              ...(order && order.price > 0 ? [{price:order.price, title:order.kind, color:"#94a3b8", keep:true}] : []),
            ]}
            fallback={<p className="p-3 text-xs text-muted-foreground">No chart available for this market.</p>} />
        </Suspense>}
        {focus && what && <p className={what === "no stop" ? "text-loss" : "text-muted-foreground"}>{what}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 px-1 py-2 text-xs text-muted-foreground">{children}</div>
      </TradeExpansion>}
    </div>
  );
}
const Said = ({ s }: { s: { done: string | null; error: string | null } }) => ((s.error ?? s.done) ? <span className={`mr-auto ${s.error ? "text-loss" : ""}`}>{s.error ?? s.done}</span> : null);

function HandOrder({ o }: { o: DeskOrder }) {
  const s = useProprSend(`order ${o.id}`);
  return (
    <HandRow order={o} id={o.id} coin={o.coin} side={o.side} what={`${o.kind === "entry" ? "" : `${o.kind} `}${hlWire(o.qty)} @ ${o.price > 0 ? hlWire(o.price) : "market"}`}>
      <Said s={s} />
      <button type="button" disabled={s.busy} onClick={() => void s.send({ do: "cancel", order: o.id })} className={plainButton} data-testid={`propr-cancel-${o.id}`}>{s.busy ? "Cancelling…" : "Cancel order"}</button>
    </HandRow>
  );
}
function HandPosition({ p }: { p: DeskPosition }) {
  const s = useProprSend(`position ${p.id}`);
  // What he typed; null while a box is untouched, which then shows the level on the account.
  const [stop, setStop] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [slip, setSlip] = useState<string | null>(null);
  const set = () => {
    // An emptied box asks for nothing: a position's stop is moved here, never taken away.
    const at = (text: string | null, was: number | null) => (text == null ? undefined : levelEdit(text, was, null, p.mark > 0 ? p.mark : p.entry) ?? undefined);
    const act = { do: "protect" as const, position: p.id, stop: at(stop, p.stop), target: at(target, p.target) };
    if (Number.isNaN(act.stop) || Number.isNaN(act.target)) return setSlip(`${Number.isNaN(act.stop) ? "Stop" : "Target"} is not a price near this trade.`);
    setSlip(null);
    const done = () => (setStop((x) => (x === stop ? null : x)), setTarget((x) => (x === target ? null : x)));
    if (act.stop == null && act.target == null) return done();
    void s.send(act).then((ok) => ok && done());
  };
  return (
    <HandRow position={p} id={p.id} coin={p.coin} side={p.side} pnl={p.pnl} what={p.stop == null ? "no stop" : ""}>
      <Said s={slip ? { done: null, error: slip } : s} />
      <button type="button" disabled={s.busy} onClick={() => void s.send({ do: "close", position: p.id, pct: 50 })} className={plainButton}>Take half off</button>
      <label className="flex items-center gap-1.5">Stop <input value={stop ?? (p.stop == null ? "" : String(p.stop))} onChange={(e) => setStop(e.target.value)} inputMode="decimal" className={field} data-testid={`propr-hand-stop-${p.id}`} /></label>
      <label className="flex items-center gap-1.5">Target <input value={target ?? (p.target == null ? "" : String(p.target))} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className={field} /></label>
      <button type="button" disabled={s.busy || (stop == null && target == null)} onClick={set} className={mainButton}>Set</button>
      <button type="button" disabled={s.busy} onClick={() => void s.send({ do: "close", position: p.id })} className={plainButton} title="Close the position at the market" data-testid={`propr-hand-close-${p.id}`}>{p.waiting ? `Close and cancel ${p.waiting} ${p.waiting === 1 ? "order" : "orders"}` : "Close"}</button>
    </HandRow>
  );
}

/** A trade of the owner's own: the numbers, then the line the server makes of them, with its button. */
function NewTrade() {
  const [market, setMarket] = useState("");
  const [side, setSide] = useState<"long" | "short">("long");
  const [px, setPx] = useState({ entry: "", stop: "", target: "", risk: "" });
  const [act, setAct] = useState<{ act: DeskAct; n: number } | null>(null);
  const one = (text: string) => {
    const n = parseTypedNumber(text);
    return n != null && n > 0 ? n : undefined;
  };
  const stop = one(px.stop);
  // Something typed that is no price is not the same as nothing typed.
  const wrong = Object.values(px).some((x) => x.trim() !== "" && one(x) == null);
  const change = (k: keyof typeof px, v: string) => (setPx((x) => ({ ...x, [k]: v })), setAct(null));
  const input = (k: keyof typeof px, name: string, hint: string) => (
    <label key={k} className="flex items-center gap-1.5">{name} <input value={px[k]} onChange={(e) => change(k, e.target.value)} placeholder={hint} inputMode="decimal" className={field} data-testid={`propr-new-${k}`} /></label>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (stop && market.trim()) setAct({ n: Date.now(), act: { do: "open", market: market.trim(), side, entry: one(px.entry), stop, target: one(px.target), risk: one(px.risk) } });
      }}
      className="space-y-2 text-xs text-muted-foreground"
      data-testid="propr-new"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input value={market} onChange={(e) => (setMarket(e.target.value), setAct(null))} placeholder="BTC" aria-label="Market" className={`${field} text-left`} data-testid="propr-new-market" />
        {(["long", "short"] as const).map((x) => (
          <button key={x} type="button" aria-pressed={side === x} onClick={() => (setSide(x), setAct(null))} className={`rounded border px-2 py-1 ${side === x ? "border-primary bg-secondary" : "border-border"}`} data-testid={`propr-new-${x}`}><SideWord side={x} /></button>
        ))}
        {input("entry", "Entry", "market")}
        {input("stop", "Stop", "")}
        {input("target", "Target", "none")}
        {input("risk", "Risk", "usual")}
        <button type="submit" disabled={!stop || !market.trim() || wrong} className={plainButton} data-testid="propr-new-review">Review</button>
      </div>
      {act && <ProprAct key={act.n} card={`new ${act.n}`} act={act.act} />}
    </form>
  );
}

/** A trade's rating as it stands now, the owner's review counted; as it was when taken for a call no longer on the sheet. */
const confOf = (sheet: SectionProps["sheet"], t: LiveTrade) => {
  const call = sheet.ctx.trades.find((x) => x.id === t.id);
  return call ? callConfidence(call) : t.conf;
};

/**
 * One trade, its chart a click away. A new answer to the record (every 15 s, every 2 s after a press) draws only the
 * rows it changed: each drew every row anew, the hundreds that are closed among them, each looking its call up in the
 * whole sheet. What is the same in a new answer is the same object as before. New prices for the calls, or a call that
 * is saved, are a new sheet, and still draw them all.
 */
export const TradeRow = memo(function TradeRow({ at = ON_PROPR, start = false, t, mid, pos, paper, scale, sheet, go, venue, risk, management }: { /** Its account, where that is not Propr. */ at?: typeof ON_PROPR; /** Opened from the start: a call linked to it. */ start?: boolean; venue?:DeskPosition; risk?:number|null; management?:ManagedPosition; t: LiveTrade; mid?: number; pos?: LivePosition; paper?: PaperTrade; /** Left out where an order's risk cannot be scaled. */ scale?: number; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  // A row left as it was would keep its amounts on show when they are to be hidden.
  const { isPublic } = usePublicMode();
  const [shown, setShown] = useState(start);
  const focus = useLayout().version === "v5";
  const [managing, setManaging] = useState(false);
  const manage = focus && !isPublic && !managing ? management : undefined;
  const entryNow = venue?.entry ?? t.fill;
  const shownStop = venue ? venue.stop : t.mine?.stop ?? t.stop;
  const shownTarget = venue ? venue.target : t.mine?.target ?? (t.noTarget ? null : t.ticket.target);
  const riskLabel = t.state === "open" ? riskText(risk ?? null) : fmtAmount(t.ticket.risk);
  const pnl = t.state === "open" ? venue?.pnl ?? pos?.pnl ?? null : t.filledAt ? t.pnl ?? 0 : null;
  const gap = t.gap ?? 0;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stopNow = t.mine?.stop ?? t.stop;
  const targetNow = t.mine?.target ?? (t.noTarget ? null : t.ticket.target);
  // What he typed; null while a box is untouched, which then shows the level in force, the coach's changes included.
  const [stop, setStop] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const send = async (body: object) => {
    setBusy(true);
    setErr(null);
    lastPress.at = Date.now();
    const ok = await apiRequest("POST", at.url, { ...body, id: t.id }).then(
      () => true,
      (e) => (setErr(plain(e)), false),
    );
    void qc.invalidateQueries({ queryKey: CALL_LINKS });
    await qc.invalidateQueries({ queryKey: at.key });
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
    lastPress.at = Date.now();
    try {
      await apiRequest("POST", at.url, { do: "cut", pct: 50, key, id: t.id });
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
    void qc.invalidateQueries({ queryKey: CALL_LINKS });
    await qc.invalidateQueries({ queryKey: at.key });
    setBusy(false);
  };
  const quit = () => send({ do: "close", was: t.state });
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
  const hand = isHand(t.id);
  const call = t.id.startsWith("lv:") ? undefined : sheet.ctx.trades.find((x) => x.id === t.id);
  const conf = call ? callConfidence(call) : t.conf;
  const from = (t.filledAt ?? t.at) / 1000;
  const requested = t.plan.entry - gap;
  const fillLine = t.fill != null && (
    <span className="mr-auto tabular-nums" title="Where it was filled, against the entry asked for (in this market's prices) and the paper pilot's" data-testid={`propr-fill-${t.id}`}>
      Fill {t.fill}
      {(!focus || t.fill !== requested) && <> · {hand ? "asked" : "coach"} {Number(requested.toPrecision(6))} · <b className={tone(-(fillCost(t) ?? 0))}>{rText(-(fillCost(t) ?? 0))}</b></>}
      {paper && (!focus || paper.entry !== t.plan.entry || paper.r != null) ? ` · paper ${Number((paper.entry - gap).toPrecision(6))}${paper.r != null ? ` (${rText(paper.r)})` : ""}` : ""}
    </span>
  );
  const controls = shown && (
    <>
      {focus && t.state !== "done" && (
        <div className="flex flex-wrap items-center gap-2 bg-secondary/30 px-2 py-2 text-xs">
          <span className="mr-auto flex flex-wrap items-center gap-2 text-muted-foreground">
            <span title="Basis for R">Initial risk {fmtAmount(t.ticket.risk)}</span>
            {t.fill != null && t.fill !== requested && <span>Fill impact {rText(-(fillCost(t) ?? 0))}</span>}
            {t.quit ? "Closing…" : !managing && cutWaits(t) ? "Partial close pending" : null}
          </span>
          <button type="button" className="rounded-md border border-border bg-card px-3 py-2 font-medium hover:bg-secondary" aria-expanded={managing} onClick={() => setManaging(!managing)} data-testid={`propr-manage-${t.id}`}>
            {managing ? "Hide controls" : manage ? "More actions" : t.state === "open" ? "Manage position" : "Manage order"}
          </button>
          {err && !managing && <span role="alert" className="w-full text-loss">{err}</span>}
        </div>
      )}
      {t.state === "done" && fillLine && <p className="flex px-1 pt-2 text-xs text-muted-foreground">{fillLine}</p>}
      {t.state !== "done" && (!focus || managing) && (
        <div className={focus ? "flex flex-wrap items-center gap-3 border-y border-border bg-card p-3 text-xs text-muted-foreground [&_button]:min-h-9 [&_input]:min-h-9" : "flex flex-wrap items-center justify-end gap-2 px-1 pt-2 text-xs text-muted-foreground"}>
          {err && <span className="mr-auto text-loss">{err}</span>}
          {!focus && !err && fillLine}
          {scale != null && !t.quit && !hand && t.state === "resting" && !t.id.startsWith("lv:") && (
            <span className="flex items-center gap-1" title="This order's risk, against the usual size. It is sent again at that size, within the limits.">
              Risk
              {[0.5, 1, 2].map((x) => (
                <button key={x} type="button" disabled={busy} aria-pressed={scale === x} onClick={() => send({ do: "scale", x })} className={`rounded border px-1.5 py-0.5 font-medium ${scale === x ? "border-primary bg-secondary text-foreground" : "border-border hover:text-foreground"}`} data-testid={`propr-scale-${x}-${t.id}`}>
                  {x === 0.5 ? "½" : `${x}×`}
                </button>
              ))}
            </span>
          )}
          {!t.quit && cutWaits(t) && <span data-testid={`propr-cutting-${t.id}`}>Taking {(t.cuts?.at(-1)?.pct ?? 50) === 50 ? "half" : `${t.cuts?.at(-1)?.pct}%`} off…</span>}
          {!t.quit && (
            <>
              <label className="flex items-center gap-1.5" title="Your own stop, in this market's prices. Nearer only: never farther than the one the trade was sized to. Empty goes back to the coach's.">
                Stop <input value={stop ?? String(stopNow)} onChange={(e) => setStop(e.target.value)} inputMode="decimal" className={`${field} ${t.mine?.stop != null ? "border-sky-500/60" : ""}`} data-testid={`propr-stop-${t.id}`} />
              </label>
              <label className="flex items-center gap-1.5" title="Your own target, in this market's prices. Empty goes back to the coach's, or to none.">
                Target <input value={target ?? (targetNow == null ? "" : String(targetNow))} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className={`${field} ${t.mine?.target != null ? "border-sky-500/60" : ""}`} data-testid={`propr-target-${t.id}`} />
              </label>
              <button type="button" disabled={busy} onClick={edit} className="rounded border border-primary bg-primary px-2.5 py-1 font-medium text-primary-foreground disabled:opacity-50" data-testid={`propr-edit-${t.id}`}>{focus ? "Set levels" : "Set"}</button>
            </>
          )}
          {!t.quit && t.state === "open" && !cutWaits(t) && (
            <button type="button" disabled={busy} onClick={cut} className={`rounded border border-border px-2.5 py-1 font-medium text-foreground hover:bg-secondary disabled:opacity-50 ${focus ? "sm:ml-auto" : ""}`} title="Sells half of what is on, at the market" data-testid={`propr-cut-${t.id}`}>
              Take half off
            </button>
          )}
          {t.quit ? (focus ? null : "Closing…") : (
            <button type="button" disabled={busy} onClick={quit} className={`rounded border border-border px-2.5 py-1 font-medium hover:bg-secondary disabled:opacity-50 ${focus ? "text-loss" : "text-foreground"}`} title={t.state === "open" ? "Close the position at the market" : "Cancel the order. The call is not taken again."} data-testid={`propr-close-${t.id}`}>
              {t.state === "open" ? "Close trade" : "Cancel order"}
            </button>
          )}
        </div>
      )}
    </>
  );
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => { setManaging(false); setShown((x) => !x); }} aria-expanded={shown} className={focus ? tradeButton : `flex w-full items-center gap-1.5 px-1 py-2 text-left text-xs sm:gap-3 sm:text-sm tabular-nums hover:bg-secondary/50`} data-testid={`propr-row-${t.id}`}>
        {focus ? <TradeLine symbol={t.instrument} side={t.ticket.side}
          source={<>{hand ? "You" : coachName(sheet.ctx, t.source)}<ConfMark c={conf} className="hidden sm:inline-flex" /></>}
          range={t.state === "done" ? fmtCallTime((t.closedAt ?? t.at) / 1000) : <TradeRange waiting={t.state === "resting"} entry={entryNow} order={t.state === "open" ? null : t.ticket.entry} stop={shownStop} target={shownTarget} mark={venue?.mark ?? pos?.mark ?? mid} short={t.ticket.side === "short"} />}
          amount={t.state === "resting" ? <EntryGap entry={t.ticket.entry} mark={mid} /> : <b className={tone(pnl)}>{pnl == null ? "—" : fmtMoney(pnl)}</b>}
          result={<>
            {t.state !== "resting" && pnl != null && t.ticket.risk > 0 && <b className={tone(pnl)}>{rText(pnl / t.ticket.risk)}</b>}
            <span className="block text-xs text-muted-foreground" data-testid={`propr-risk-${t.id}`} title={"Initial risk " + fmtAmount(t.ticket.risk)}>{risk != null && risk <= 0 ? "" : t.state === "done" ? "Initial " : "Risk "}{riskLabel}</span>
          </>}
        /> : <>
        <span className="h-4 w-0.5 shrink-0 rounded" style={{ background: coachColor(sheet.ctx, t.source) }} />
        <span className="w-28 truncate text-muted-foreground max-sm:hidden">{hand ? "You" : coachName(sheet.ctx, t.source)}</span>
        <b className="w-24 truncate"><SymbolIcon symbol={t.instrument} size={14} />{t.instrument}</b>
        <span className="w-12"><SideWord side={t.ticket.side} /></span>
        <ConfMark c={conf} className="w-16 max-sm:hidden" />

        <span className="w-16 text-right text-muted-foreground sm:w-24" title={t.state === "done" ? "What it risked" : "Result at the exchange stop, before costs"} data-testid={`propr-risk-${t.id}`}>
          {riskLabel}
        </span>
        <b className={`w-24 text-right ${tone(pnl)}`}>{pnl == null ? "–" : fmtMoney(pnl)}</b>
        <span className={`w-16 text-right ${tone(pnl)}`}>{pnl != null && t.ticket.risk > 0 ? rText(pnl / t.ticket.risk) : ""}</span>
        <span className="ml-auto text-[11px] text-muted-foreground max-sm:hidden">{fmtCallTime((t.closedAt ?? t.filledAt ?? t.at) / 1000)}</span>
        </>}
      </button>
      {!focus && controls}
      {shown && <TradeExpansion symbol={t.instrument} onClose={() => {setManaging(false); setShown(false);}}>
      {call && <TradeUnfold ctx={sheet.ctx} t={call} go={go} belowChart={focus ? controls : null} ours={t.state === "open" && entryNow != null ? { management:manage, riskUnit:venue && venue.qty>0 ? t.ticket.risk/venue.qty : undefined, from: t.filledAt ?? t.at, entry: entryNow + gap, stop: shownStop == null ? null : shownStop + gap, target: shownTarget == null ? null : shownTarget + gap } : true} />}
      {!call && (
        <div className="space-y-2 pb-3">
          <Suspense fallback={<div style={{ height: 420 }} className="rounded-md border border-dashed border-border" />}>
            <TradeTerminalChart
              symbol={t.instrument}
              focus={focus} personal={!focus || hand} management={manage}
              levels={focus && t.state!=="done" ? [
                { price:(entryNow ?? t.ticket.entry) + gap, title:"Entry", color:"#94a3b8", keep:true },
                ...(shownStop == null ? [] : [{ price:shownStop + gap, title:"SL", color:downColor(), keep:true }]),
                ...(shownTarget == null ? [] : [{ price:shownTarget + gap, title:"TP", color:upColor(), keep:true }]),
              ] : []}
              height={420}
              from={from}
              position={t.state === "done" && !t.filledAt ? null : { from, ahead:t.state === "resting", riskUnit:venue && venue.qty>0 ? t.ticket.risk/venue.qty : undefined, to: t.closedAt ? t.closedAt / 1000 : null, entry: (entryNow ?? t.ticket.entry) + gap, stop: t.state === "done" ? t.ticket.stop + gap : shownStop == null ? null : shownStop + gap, target: t.state === "done" ? (t.ticket.target == null ? null : t.ticket.target + gap) : shownTarget == null ? null : shownTarget + gap }}
              fallback={<p className="px-1 text-xs text-muted-foreground">No chart for this market.</p>}
              testId="propr-chart"
            />
          </Suspense>
          {focus && controls}
          <p className="flex justify-between px-1 text-xs text-muted-foreground">
            <span>{[t.state === "done" ? t.how : "", conf ? confidenceSays(conf) : ""].filter(Boolean).join(" · ")}</span>
            {!hand && <button type="button" onClick={() => (t.id.startsWith("lv:") ? go("symbols", t.instrument) : go("traders", `trade:${t.id}`))} className="text-sky-400 underline-offset-2 hover:underline">
              {t.id.startsWith("lv:") ? "The level's market →" : "The coach's trade →"}
            </button>}
          </p>
        </div>
      )}
      </TradeExpansion>}
    </div>
  );
});

function Live({ d, unread, sheet, go, only }: { /** One trade alone, opened, as a call links to it. */ only: string | null; d: Extract<LiveData, { enabled: true }>; unread: boolean; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const focus = useLayout().version === "v5";
  const qc = useQueryClient();
  const [busy, setBusy] = useState<Press | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const press = async (what: Press) => {
    setBusy(what);
    setErr(null);
    lastPress.at = Date.now();
    try {
      await apiRequest("POST", "/api/call-sheet/propr/live", { do: what });
    } catch (e) {
      setErr(plain(e));
    }
    void qc.invalidateQueries({ queryKey: CALL_LINKS });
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
  const bad = [d.test, d.testOther, d.testBoth].find((t) => t?.state === "failed");
  const failed = bad ? bad.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what}: ${s.note}` : s.what)).join(", ") : null;
  const posOf = (t: LiveTrade) => livePart(t, d.positions.find((p) => p.id === t.positionId) ?? d.positions.find((p) => p.coin === t.ticket.coin && p.side === t.ticket.side)) ?? undefined;
  const open = d.trades.filter((t) => t.state === "open");
  const resting = d.trades.filter((t) => t.state === "resting");
  const mids = useOrderMids(focus ? resting.map(t => t.ticket.coin) : []);
  const done = d.trades.filter((t) => t.state === "done" && t.filledAt).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const mine = new Set(open.map((t) => posOf(t)?.id));
  // The whole account, as Propr has it: what no trade here follows is shown beside those that are.
  const { data: desk, error: deskErr, dataUpdatedAt: deskAt, isPaused: deskPaused } = useQuery<Desk>({ queryKey: PROPR_DESK, refetchInterval: 30_000 });
  const read = !!desk && !deskErr && !deskPaused;
  const known = read && !unread;
  // Kept between two reads, so a row left as it was is not drawn anew.
  const exposures = useMemo(() => new Map(open.map((t) => {
    // Its own part, where the position is shared or the account cannot be read.
    const own = { risk: ownRisk(t, posOf(t)) };
    if (!known) return [t.id, own];
    const venue = desk!.positions.find(p => p.id === t.positionId && p.coin === t.ticket.coin && p.side === t.ticket.side);
    if (!venue || (venue.trade && venue.trade!==t.id) || t.shared || open.some(x => x !== t && x.positionId === venue.id)) return [t.id, own];
    return [t.id, { venue, risk:deskRisk(venue,desk!), management:managedPosition(venue,desk!,d.trades,d.at,deskAt) }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }) as [string, { risk: number | null; venue?: DeskPosition; management?: ManagedPosition }][]), [d, desk, known, deskAt]);
  // Of the whole account, or not known: a position no trade here follows counts too.
  const risks = read ? desk!.positions.map(p => deskRisk(p,desk!)) : [null];
  const [adding, setAdding] = useState(false);
  const others = (desk?.positions ?? []).filter((p) => !p.trade && !mine.has(p.id));
  // Without that read, at least what the sender saw last.
  const seen = desk ? [] : d.positions.filter((p) => !mine.has(p.id));
  // A stop or target of a position shown is the position's own, not a line beside it.
  const loose = (desk?.orders ?? []).filter((o) => !o.trade && (o.kind === "entry" || ![...desk!.positions, ...desk!.orders.filter((x) => x.kind === "entry")].some((p) => p.coin === o.coin && p.side === o.side)));
  const wins = done.filter((t) => (t.pnl ?? 0) > 0).length;
  const fills = fillTally(d.trades.filter((t) => !isHand(t.id)), d.paper ?? {});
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
  const history = <>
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
  </>;
  const group = (name: string, list: LiveTrade[], extra?: React.ReactNode) =>
    (list.length > 0 || extra) && (
      <section className="space-y-1">
        <h3 className={title}>{name}</h3>
        {list.length > 0 && (focus ? (
          <div className={tradeGrid + " border-b border-border py-2 text-xs text-muted-foreground"}>
            <span className="text-left">Market</span>
            <span className="text-center max-sm:hidden">{list[0].state === "done" ? "" : "Range"}</span>
            <span>{list[0].state === "resting" ? "To entry" : "P&L"}</span>
            <span>{list[0].state === "resting" ? "Risk" : "R / risk"}</span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 border-b border-border/60 px-1 py-1 text-[11px] text-muted-foreground sm:gap-3">
            <span className="w-0.5 shrink-0" />
            <span className="w-28 max-sm:hidden">Source</span>
            <span className="w-24">Market</span>
            <span className="w-12">Side</span>
            <span className="w-16 max-sm:hidden">Confidence</span>
            <span className="w-16 text-right sm:w-24">Risk</span>
            <span className="w-24 text-right">P&L</span>
            <span className={`w-16 text-right ${focus ? "max-lg:hidden" : ""}`}>R</span>
            <span className="ml-auto max-sm:hidden">Time</span>
          </div>
        ))}
        <div>{list.map((t) => <TradeRow key={t.id} start={t.id === only} t={t} {...exposures.get(t.id)} mid={t.state === "resting" ? mids[t.ticket.coin] : undefined} pos={t.state === "open" ? posOf(t) : undefined} paper={d.paper?.[t.id]} scale={scaleWanted(t, d.scale)} sheet={sheet} go={go} />)}</div>
        {extra}
      </section>
    );
  const stale = old && <span className="text-xs text-amber-500">read {fmtCallTime(d.at! / 1000)}</span>;
  // What is wrong with the account is said on one trade's page too: its price and its controls stand on the same reading.
  const wrong = <>
    {deskErr && <p className="text-xs text-loss">The account's orders could not be read: {plain(deskErr, true)}</p>}
    {(err ?? d.halted ?? failed) && <p className="text-xs text-loss" data-testid="propr-problem">{err ?? d.halted ?? `Test failed: ${failed}`}</p>}
  </>;
  if (only) {
    const one = [open, resting, done].map((l) => l.filter((t) => t.id === only)).find((l) => l.length);
    const waits = d.waiting.find((w) => w.id === only);
    if (one || waits) return (
      <section className="space-y-3" data-testid="propr-one">
        <div className="flex flex-wrap items-center gap-3">
          <a href="#/calls/propr" className="text-xs text-sky-400 underline-offset-2 hover:underline">← All trades</a>
          {!d.on && <span className="text-xs text-muted-foreground">Automation off</span>}
          {stale}
        </div>
        {wrong}
        {one ? group({ open: "Open", resting: "Orders", done: "Closed" }[one[0].state], one) : <WaitRow key={only} start w={waits!} sheet={sheet} go={go} />}
      </section>
    );
  }
  return (
    <section className="space-y-5" data-testid="propr-live">
      {only && <p className="text-xs text-muted-foreground">{d.trades.some((t) => t.id === only) ? "Its order did not fill." : "That call has no order or trade on Propr."}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={title}>Live account <span className="font-normal normal-case tracking-normal">{d.size > 0 ? `${fmtFees(d.size)} · ` : ""}{d.on ? "Automation on" : "Automation off"}</span></h3>
        {stale}
        <span className="ml-auto flex flex-wrap justify-end gap-2">
          {d.on && <button type="button" aria-expanded={adding} onClick={() => setAdding((x) => !x)} className="rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-secondary" data-testid="propr-new-open">New trade</button>}
          {ready && d.testOther?.state !== "passed" && button("testOther", "Test other markets", false)}
          {ready && !severalOn(d) && button("testBoth", "Test several on one coin", false)}
          {d.on ? button("stop", "Stop automation", false) : (
            <>
              {!running && button("test", "Test", !ready)}
              {ready && button("start", "Start automation", true)}
            </>
          )}
        </span>
      </div>
      {d.on && adding && <NewTrade />}
      {wrong}
      {d.size > 0 && d.total != null && (
        <div className="space-y-4 rounded-xl border border-card-border bg-card p-4 shadow-sm">
          <div className="grid items-center gap-x-8 gap-y-4 md:grid-cols-[auto_minmax(0,1fr)]">
            <p className="flex flex-col" title={`Equity ${fmtFees(d.size + d.total)}`}>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">PnL</span>
              <b className={`text-2xl tracking-tight tabular-nums ${tone(d.total)}`} data-testid="propr-pnl">{fmtMoney(d.total)}</b>
            </p>
            <ChallengeRange size={d.size} total={d.total} day={d.day} />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-3 text-xs tabular-nums text-muted-foreground">
            <span title="Gross loss at all account stops before costs. Locked gains excluded.">At risk <b className="text-foreground">{risks.every(v => v != null) ? fmtAmount(risks.reduce<number>((s,v) => s + Math.max(0,v ?? 0),0)) : "—"}</b></span>
            {done.length > 0 && <span title="Winning trades of those closed">Won <b className="text-foreground">{wins}/{done.length}</b></span>}
            {fills.cost != null && <span title={`What the fills cost against the coaches' own entries, on average over ${fills.n} filled trades. Negative is a better price than his.`} data-testid="propr-fill-cost">Fills <b className="text-foreground">{rText(-fills.cost)}</b></span>}
            {fills.both > 0 && <span title={`The same ${fills.both} closed trades here and on the paper pilot`} data-testid="propr-vs-paper">Live <b className={tone(fills.live)}>{rText(fills.live)}</b> · paper <b className={tone(fills.paper)}>{rText(fills.paper)}</b></span>}
          </div>
          {focus && (curve.length > 1 || bands.length > 0) ? (
            <details><summary className="cursor-pointer text-xs text-muted-foreground">Performance breakdown</summary>{history}</details>
          ) : history}
        </div>
      )}
      {group("Open", open, others.length + seen.length > 0 && [...others.map((p) => <HandPosition key={p.id} p={p} />), ...seen.map((p) => <HandRow key={p.id} id={p.id} coin={p.coin} side={p.side} pnl={p.pnl} what="">Propr did not give its orders</HandRow>)])}
      {group("Orders", resting, loose.length > 0 && loose.map((o) => <HandOrder key={o.id} o={o} />))}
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
          <Skipped list={d.decisions} sheet={sheet} go={go} />
        </details>
      )}
      <OwnitPanel ctx={sheet.ctx} />
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">Key connected · change</summary>
        <div className="pt-1"><KeyForm saved /></div>
      </details>
    </section>
  );
}

export default function ProprSection({ sheet, arg, go }: SectionProps) {
  // Asked again at once when the tab is looked at again or the line comes back: what it shows may be an hour old.
  const q = useQuery<LiveData>({ queryKey: LIVE, refetchInterval: (query) => livePollMs(query.state.data?.enabled ? query.state.data : null, lastPress.at, Date.now()), refetchOnWindowFocus: "always", refetchOnReconnect: "always" });
  const live = q.data;
  const { data: d } = useQuery<ProprData>({ queryKey: ["/api/call-sheet/propr"], refetchInterval: 60_000, enabled: live?.enabled === false });
  if (live?.enabled) return <Live d={live} unread={q.isError || q.isPaused} sheet={sheet} go={go} only={arg?.startsWith("trade:") ? arg.slice(6) : null} />;
  if (!d?.on) return <p className="text-sm text-muted-foreground">{live || q.isError ? "Propr is off." : "Loading…"}</p>;
  return (
    <section className="space-y-1" data-testid="propr-test">
      <h3 className={title}>
        Propr <span className="font-normal normal-case tracking-normal">{fmtFees(d.size)} · test, nothing sent</span>
      </h3>
      {live && !live.key && <KeyForm />}
      <Skipped list={d.decisions} sheet={sheet} go={go} />
    </section>
  );
}
