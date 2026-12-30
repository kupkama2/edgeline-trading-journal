/** The coaches' trades over every account: what is at risk and waiting, and where each one is live. */
import { Suspense, lazy, useState, type CSSProperties } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ACCOUNTS, type AccountCell, type AccountId, type AccountSum, type Board, type BoardRow, type Ref, type Risk } from "@shared/accounts";
import { coachName, lastPrice } from "@shared/call-sheet-view";
import { fmtAmount, fmtMoney } from "@shared/metrics";
import { cellOpeners, openedText, openerText, plainName } from "@shared/opened-by";
import { isHand } from "@shared/propr-desk";
import { keptNumberFormat } from "@shared/kept-format";
import { riskText } from "@/lib/propr-position";
import { downColor, upColor } from "@/lib/chart-theme";
import { useOrderMids } from "@/lib/order-mids";
import { coachColor } from "@/lib/call-sheet";
import { SymbolIcon } from "@/components/symbol-icon";
import { TradeExpansion } from "@/components/trade-expansion";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { LINK_WORD, Mark } from "./call-links";
import { SideWord, fmtCallTime, grouped, tone } from "./record-bits";
import { TradeUnfold, type SectionProps } from "./traders";

const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));
/** The page where an account's trades are managed. */
const PAGE: Partial<Record<AccountId, string>> = { propr: "propr", hl: "hyperliquid", ownit: "propr" };
/** Where one of an account's own trades is managed. */
const refHref = (id: AccountId, ref: string): string => (ref.startsWith("journal:") ? `#/trade/${ref.slice(8)}` : id === "ownit" ? "#/calls/propr" : `#/calls/${PAGE[id]}/${encodeURIComponent(`trade:${ref}`)}`);
export const ACCOUNTS_BOARD = ["/api/call-sheet/accounts"];
/** On a phone, where a column is narrow. */
const SHORT: Partial<Record<AccountId, string>> = { hl: "HL" };
const heading = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const link = "text-sky-400 underline-offset-2 hover:underline";
const priceText = keptNumberFormat("en-US", (digits) => ({ maximumSignificantDigits: digits }));
/** Dollars at work on one account: a dash for none. */
const usd = (n: number) => (n > 0 ? fmtAmount(n) : "—");
export const rCount = (r: number): string => `${r.toFixed(1)}R`;

/** What an account's cell says: the money there, or in a word why there is none. */
export function cellText(c: AccountCell): string {
  if (c.state === "open") return c.open == null ? (c.why === "Stop unconfirmed" ? "stop?" : "no stop") : riskText(c.open);
  if (c.state === "order") return fmtAmount(c.rest ?? 0);
  return c.state === "none" ? "—" : LINK_WORD[c.state];
}
function Cell({ c, name }: { c: AccountCell; name: string }) {
  const live = c.state === "open" || c.state === "order";
  const says = [`${name}: ${c.state === "none" ? "not there" : LINK_WORD[c.state]}`, c.state === "open" && c.rest ? `${fmtAmount(c.rest)} more in orders` : "", c.why].filter(Boolean).join(" · ");
  return (
    <span title={says} aria-label={`${says}${live ? ` · ${cellText(c)}` : ""}`} className={`inline-flex items-center justify-end gap-1 whitespace-nowrap sm:gap-1.5 ${c.state === "open" && c.open == null ? "text-loss" : live ? "" : "text-xs text-muted-foreground"}`}>
      <Mark state={c.state} />{c.state === "waiting" ? null : cellText(c)}
    </span>
  );
}

const Total = ({ name, risk, unknown, extra }: { name: string; risk: Risk; unknown?: number; extra?: number }) => (
  <span className="flex flex-col items-end self-start" data-testid={`accounts-${name.toLowerCase()}`}>
    <b className="text-xl tracking-tight sm:text-2xl">{fmtAmount(risk.usd)}</b>
    <span className="text-sm text-muted-foreground" title="Each trade counts as 1R, whatever its size and on however many accounts">{rCount(risk.r)}</span>
    {!!unknown && <span className="text-xs text-loss">+ {unknown} without a stop</span>}
    {!!extra && <span className="text-xs text-amber-500" title="Open on an account but not followed by Edgeline, so its risk is not known here">+ {extra} not counted</span>}
  </span>
);
const sumGrid = "grid grid-cols-[minmax(0,1fr)_7rem_7rem] items-center gap-x-4 sm:grid-cols-[minmax(0,1fr)_9rem_9rem]";

function AccountLine({ a, late, own }: { a: AccountSum; late: boolean; own: number }) {
  // Off and with nothing on it, there is nothing for an old read to get wrong.
  // With nothing running an account is read every five minutes.
  const old = !a.own && (a.on || a.live > 0 || !!a.extra) && (late || a.at == null || Date.now() - a.at > 6 * 60_000);
  return (
    <div className={`${sumGrid} border-t border-border/60 py-2 text-right text-sm`} data-testid={`account-${a.id}`}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-left">
        {PAGE[a.id] ? <a href={`#/calls/${PAGE[a.id]}`} className="font-medium hover:underline">{ACCOUNTS[a.id]}</a> : <span className="font-medium">{ACCOUNTS[a.id]}</span>}
        {!a.on && <span className={`text-xs ${a.halted ? "text-loss" : "text-muted-foreground"}`}>{a.halted ?? "off"}</span>}
        {old && <span className="text-xs text-amber-500" title="These figures may be out of date">{a.at == null ? "not read since the server started" : `read ${fmtCallTime(a.at / 1000)}`}</span>}
        {!!a.extra && <span className="text-xs text-muted-foreground" title="On the account, but not followed by Edgeline: not in these figures">{a.extra} not followed</span>}
        {own > 0 && <span className="text-xs text-muted-foreground" title="Your own trades that are no coach's: not in these figures">{own} of your own</span>}
      </span>
      <span>{usd(a.open)}{a.unknown > 0 && <span className="text-loss"> +?</span>}</span>
      <span>{usd(a.waiting)}</span>
    </div>
  );
}

/** The owner's trades that could be this one after all: same market, same way. */
function mayJoin(b: Board, row: BoardRow): { ref: string; says: string }[] {
  const name = (s: string) => s.replace(/^[a-z]+:/, "").toUpperCase();
  const fits = (s: string, side: string) => name(s) === name(row.instrument) && side === row.side;
  const says = (id: AccountId, entry: number) => `${ACCOUNTS[id]} · ${priceText(entry, 7)}`;
  return [
    ...b.loose.filter((h) => fits(h.symbol, h.side)).map((h) => ({ ref: h.ref, says: says(h.account, h.entry) })),
    ...b.rows.filter((r) => r.id !== row.id && isHand(r.id) && fits(r.instrument, r.side)).map((r) => ({ ref: r.id, says: says("propr", r.entry) })),
  ];
}

function Row({ row, ids, mark, sheet, go, others }: { others: { ref: string; says: string }[]; row: BoardRow; ids: AccountId[]; mark: number | null; sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const [shown, setShown] = useState(false);
  const { ctx } = sheet;
  const call = ctx.trades.find((t) => t.id === row.id);
  const byHand = row.source === "you";
  const name = (id: string) => coachName(ctx, id);
  const live = ids.filter((id) => ["open", "order"].includes(row.cells[id]?.state ?? "none") && row.cells[id]?.refs?.length);
  // The accounts have a column each: they are named only where they differ.
  const opened = live.length ? openedText(live.map((id) => ({ where: ACCOUNTS[id], who: cellOpeners(row.source, row.cells[id]!) })), name).who : byHand ? "Me" : plainName(name(row.source));
  const gap = row.gap ?? 0;
  const ahead = row.state !== "open";
  const at = (n: number | null | undefined) => (n == null ? null : n + gap);
  const stop = row.stop ?? (row.coin ? null : call?.stop);
  const target = row.target === undefined ? call?.target : row.target;
  const why = ids.map((id) => row.cells[id]?.why).find(Boolean);
  const pnl = (id: AccountId) => {
    const c = row.cells[id];
    return c?.pnl ?? (c?.at && mark != null ? (mark - c.at.entry) * c.at.qty : undefined);
  };
  const move = useMutation({
    mutationFn: (x: { ref: string; to: string | null }) => apiRequest("POST", ACCOUNTS_BOARD[0], x),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_BOARD }),
  });
  const act = (id: AccountId, r: Ref) => (
    <span key={r.id} className="inline-flex items-center gap-3">
      {r.hand && r.id !== row.id && <button type="button" disabled={move.isPending} onClick={() => move.mutate({ ref: r.id, to: null })} className="text-muted-foreground hover:text-foreground hover:underline" title="Take it out of this trade">Not this trade</button>}
      {!/^(ownit|coaches):/.test(r.id) && <a href={refHref(id, r.id)} className={link}>Manage</a>}
    </span>
  );
  // The unfolded trade says "Propr" over a record: one that is only on another account opens as the coach's own.
  const onPropr = ["open", "order", "waiting"].includes(row.cells.propr?.state ?? "none");
  const below = (
    <div className="divide-y divide-border/60 px-2 text-xs tabular-nums" data-testid={`accounts-of-${row.id}`}>
      {ids.map((id) => {
        const c = row.cells[id] ?? { state: "none" as const };
        return (
          <div key={id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
            <span className="w-24 font-medium">{ACCOUNTS[id]}</span>
            {live.includes(id) && <span className="text-muted-foreground">{openerText(cellOpeners(row.source, c), name)}</span>}
            <span className="inline-flex items-center gap-1.5"><Mark state={c.state} />{c.state === "none" ? "Not there" : LINK_WORD[c.state]}</span>
            {(c.state === "open" || c.state === "order") && <span>{cellText(c)}{c.state === "open" && c.rest ? ` + ${fmtAmount(c.rest)} in orders` : ""}</span>}
            {pnl(id) != null && <span className={tone(pnl(id)!)}>{fmtMoney(pnl(id)!)}</span>}
            {c.why && c.why !== cellText(c) && <span className="text-muted-foreground">{c.why}</span>}
            {!!c.refs?.length && <span className="ml-auto flex flex-wrap gap-x-4">{c.refs.map((r) => act(id, r))}</span>}
          </div>
        );
      })}
      {(others.length > 0 || move.isError) && (
        <div className="flex flex-wrap items-center gap-3 py-2">
          {others.length > 0 && <select value="" disabled={move.isPending} onChange={(e) => move.mutate({ ref: e.target.value, to: row.id })} aria-label="Add a trade that is the same" className="rounded-md border border-border bg-card px-2 py-1">
            <option value="" disabled>+ Same trade</option>
            {others.map((o) => <option key={o.ref} value={o.ref}>{o.says}</option>)}
          </select>}
          {move.isError && <span className="text-loss">Not saved. Try again.</span>}
        </div>
      )}
    </div>
  );
  return (
    <div className="border-b border-border/50">
      <button type="button" onClick={() => setShown((x) => !x)} aria-expanded={shown} className={`${rowGrid} py-2 text-right text-xs tabular-nums hover:bg-secondary/50 sm:text-sm`} data-testid={`accounts-row-${row.id}`}>
        <span className="flex min-w-0 items-center gap-2 text-left">
          <span className="h-7 w-0.5 shrink-0 rounded" style={{ background: byHand ? undefined : coachColor(ctx, row.source) }} />
          <span className="shrink-0 max-sm:hidden"><SymbolIcon symbol={row.instrument} size={20} /></span>
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2"><b className="truncate">{row.instrument}</b><SideWord side={row.side} /></span>
            <span className="block truncate text-xs text-muted-foreground">{opened}</span>
          </span>
        </span>
        <span className="min-w-0 max-sm:hidden">
          <TradeRange {...(ahead ? { order: row.entry } : { entry: row.entry })} mark={mark} stop={stop} target={target} short={row.side === "short"} />
        </span>
        {row.state === "waiting" ? (
          <span className="col-[3/-1] truncate text-xs text-muted-foreground max-sm:col-[2/-1]" title={row.cond ?? why}>{(row.cond && grouped(row.cond)) ?? (mark != null ? <EntryGap entry={row.entry} mark={mark} /> : why)}</span>
        ) : <>
          <span className="font-medium">
            {row.state === "open" ? (ids.some((id) => row.cells[id]?.open === null) ? (row.open.usd > 0 ? `${fmtAmount(row.open.usd)} +?` : "?") : fmtAmount(row.open.usd)) : fmtAmount(row.waiting.usd)}
            {row.state === "open" && row.waiting.usd > 0 && <span className="block text-xs font-normal text-muted-foreground" title="In orders that have not filled">+{fmtAmount(row.waiting.usd)}<span className="max-sm:hidden"> waiting</span></span>}
          </span>
          {ids.map((id) => <Cell key={id} c={row.cells[id] ?? { state: "none" }} name={ACCOUNTS[id]} />)}
        </>}
      </button>
      {shown && <TradeExpansion symbol={row.instrument} onClose={() => setShown(false)}>
        {call ? <TradeUnfold ctx={ctx} t={call} go={go} belowChart={below} ours={!onPropr ? undefined : row.coin && row.from ? { from: row.from, ahead, riskUnit: row.riskUnit, entry: row.entry + gap, stop: at(stop), target: at(target) } : true} /> : <>
          <Suspense fallback={<div className="h-96 animate-pulse bg-secondary" />}>
            <TradeTerminalChart symbol={row.instrument} focus height={420} from={row.from ? row.from / 1000 : undefined}
              levels={[
                { price: row.entry + gap, title: "Entry", color: "#94a3b8", keep: true },
                ...(stop == null ? [] : [{ price: stop + gap, title: "SL", color: downColor(), keep: true }]),
                ...(target == null ? [] : [{ price: target + gap, title: "TP", color: upColor(), keep: true }]),
              ]}
              fallback={<p className="px-1 text-xs text-muted-foreground">No chart for this market.</p>} testId="accounts-chart" />
          </Suspense>
          {below}
        </>}
      </TradeExpansion>}
    </div>
  );
}
const rowGrid = "grid w-full items-center gap-x-3 px-2 [grid-template-columns:var(--narrow)] sm:gap-x-4 sm:px-4 sm:[grid-template-columns:var(--wide)]";

export default function AccountsSection({ sheet, go }: SectionProps) {
  const q = useQuery<Board>({ queryKey: ACCOUNTS_BOARD, refetchInterval: 15_000, refetchOnWindowFocus: "always", refetchOnReconnect: "always" });
  const b = q.data;
  const mids = useOrderMids((b?.rows ?? []).flatMap((r) => (r.coin ? [r.coin] : [])));
  if (!b) return <p className="text-sm text-muted-foreground">{q.isError ? "The accounts could not be read." : "Loading…"}</p>;
  if (!b.accounts.length) return <p className="text-sm text-muted-foreground">No account is connected yet.</p>;
  const late = q.isError || q.isPaused;
  const ids = b.accounts.map((a) => a.id);
  const cols = { "--wide": `minmax(0,1.3fr) minmax(0,1.7fr) repeat(${ids.length + 1}, minmax(5rem,.7fr))`, "--narrow": `minmax(0,1.5fr) repeat(${ids.length + 1}, minmax(0,1fr))` } as CSSProperties;
  const group = (name: string, state: BoardRow["state"], what: string) => {
    const list = b.rows.filter((r) => r.state === state);
    if (!list.length) return null;
    return (
      <section>
        <h3 className={heading}>{name} <span className="font-normal">{list.length}</span></h3>
        {state !== "waiting" && (
          <div className={`${rowGrid} border-b border-border py-2 text-right text-xs text-muted-foreground`}>
            <span className="text-left">Market</span><span className="text-center max-sm:hidden">Range</span><span>{what}</span>
            {ids.map((id) => <span key={id} title={ACCOUNTS[id]}>{SHORT[id] ? <><span className="sm:hidden">{SHORT[id]}</span><span className="max-sm:hidden">{ACCOUNTS[id]}</span></> : ACCOUNTS[id]}</span>)}
          </div>
        )}
        {list.map((r) => <Row key={r.id} row={r} ids={ids} mark={r.coin ? mids[r.coin] ?? null : lastPrice(sheet.ctx.candles, r.instrument)} sheet={sheet} go={go} others={mayJoin(b, r)} />)}
      </section>
    );
  };
  return (
    <section className="space-y-6" style={cols} data-testid="accounts">
      <div className="rounded-xl border border-card-border bg-card p-4 tabular-nums shadow-sm">
        <div className={`${sumGrid} pb-3 text-right`}>
          <span className={`text-left ${heading}`}>All accounts</span>
          <span className={heading} title="Lost if every stop is hit, costs included. Gains a stop has locked in are not taken off.">Open risk</span>
          <span className={heading} title="Lost if every order out also fills and is stopped, costs included. Calls that wait with no order out are not in it.">Waiting risk</span>
          <span />
          <Total name="Open" risk={b.open} unknown={b.accounts.reduce((n, a) => n + a.unknown, 0)} extra={b.extra} />
          <Total name="Waiting" risk={b.waiting} />
        </div>
        {b.accounts.map((a) => <AccountLine key={a.id} a={a} late={late} own={b.loose.filter((h) => h.account === a.id).length} />)}
      </div>
      {group("Open", "open", "Total")}
      {group("Orders", "order", "Total")}
      {group("No order yet", "waiting", "")}
    </section>
  );
}
