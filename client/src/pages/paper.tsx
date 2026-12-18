import { SymbolIcon } from "@/components/symbol-icon";
import { useEffect, useMemo, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-button";
import { PaperChart, type PaperLine } from "@/components/paper-chart";
import { downColor, upColor } from "@/lib/chart-theme";
import { usePaperAccount, usePaperCandles } from "@/lib/paper";
import { parseLooseNumber } from "@shared/loose-number";
import { fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { PAPER_MARKETS, PAPER_START, PAPER_TFS, amend, cancelOrder, closePosition, openPnl, openR, paperEquity, placeOrder, type PaperMarket, type PaperOrder, type PaperPosition, type PaperResult, type PaperSide, type PaperTf, type PaperTrade } from "@shared/paper";

/**
 * Paper: ten thousand pretend dollars, traded from a chart on live prices.
 *
 * The chart carries the prices: an entry, a stop and a target are lines on it, for what is open, what is
 * resting and what the ticket would place. A click on the chart puts its price in the ticket field that is
 * waiting for one. The lists under the ticket are one line a trade, and a click on one opens it in the
 * ticket's place, to move its stop or target or to close it. All of it is kept in this browser only.
 */
type Field = "price" | "stop" | "target";
const ENTRY = "#9aa0ac";
const numOrNull = (s: string): number | null => (s.trim() ? parseLooseNumber(s) : null);
const text = (n: number | null | undefined) => (n == null ? "" : String(n));

function Seg<T extends string>({ value, options, onChange, testId }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; testId: string }) {
  return (
    <div className="flex items-center rounded-md border border-border/70 p-0.5" role="group" data-testid={testId}>
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          data-testid={`${testId}-${id}`}
          className={`flex-1 whitespace-nowrap rounded px-2 py-1 text-xs font-medium transition-colors ${value === id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function PriceField({ label, value, onChange, armed, onArm, testId }: { label: string; value: string; onChange: (v: string) => void; armed?: boolean; onArm?: () => void; testId: string }) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onArm}
        inputMode="decimal"
        autoComplete="off"
        data-testid={testId}
        className={`h-8 w-full min-w-0 rounded-md border bg-background px-2 text-right font-mono text-[13px] outline-none transition-colors ${armed ? "border-primary" : "border-border/70"}`}
      />
    </label>
  );
}

/** One trade, one line: a bar for its side, the market, and the one figure. */
function Row({ side, symbol, figure, tone, selected, onClick, testId }: { side: PaperSide; symbol: string; figure: string; tone: "gain" | "loss" | "muted"; selected?: boolean; onClick?: () => void; testId: string }) {
  const body = (
    <>
      <span className={`h-4 w-[3px] shrink-0 rounded-full ${side === "long" ? "bg-gain" : "bg-loss"}`} />
      <span className="w-16 truncate text-left font-medium"><SymbolIcon symbol={symbol} size={14} />{symbol}</span>
      <span className="text-muted-foreground">{side}</span>
      <span className={`ml-auto font-mono ${tone === "gain" ? "text-gain" : tone === "loss" ? "text-loss" : "text-muted-foreground"}`}>{figure}</span>
    </>
  );
  const cls = `flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs ${selected ? "bg-secondary" : ""}`;
  return onClick ? (
    <button type="button" onClick={onClick} aria-pressed={selected} className={`${cls} transition-colors hover:bg-secondary/60`} data-testid={testId}>
      {body}
    </button>
  ) : (
    <div className={cls} data-testid={testId}>
      {body}
    </div>
  );
}

const toneOf = (v: number | null | undefined): "gain" | "loss" | "muted" => (v == null || v === 0 ? "muted" : v > 0 ? "gain" : "loss");

function Group({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{name}</div>
      {children}
    </div>
  );
}

export default function Paper() {
  const { account, update, marks, reset } = usePaperAccount();
  const [market, setMarket] = useState<PaperMarket>("BTC");
  const [tf, setTf] = useState<PaperTf>("15m");
  const bars = usePaperCandles(market, tf);
  const mark = marks[market] ?? null;

  // The ticket.
  const [side, setSide] = useState<PaperSide>("long");
  const [type, setType] = useState<"market" | "limit">("market");
  const [price, setPrice] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [sizeBy, setSizeBy] = useState<"risk" | "notional">("risk");
  const [amount, setAmount] = useState("100");
  // The field the next click on the chart fills.
  const [armed, setArmed] = useState<Field | null>("stop");
  const [error, setError] = useState<string | null>(null);

  // A trade opened from the list takes the ticket's place.
  const [picked, setPicked] = useState<string | null>(null);
  const pos = account.positions.find((p) => p.id === picked) ?? null;
  const order = pos ? null : (account.orders.find((o) => o.id === picked) ?? null);
  const item: PaperPosition | PaperOrder | null = pos ?? order;
  const [editStop, setEditStop] = useState("");
  const [editTarget, setEditTarget] = useState("");
  useEffect(() => {
    if (!item) return;
    setEditStop(text(item.stop));
    setEditTarget(text(item.target));
    setArmed("stop");
    setError(null);
    // Only when another trade is opened: its own stop moving under the fields must not retype them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);
  // Filled, stopped or closed while it was open here: back to the ticket.
  useEffect(() => {
    if (picked && !item) setPicked(null);
  }, [picked, item]);

  const apply = (r: PaperResult): boolean => {
    setError(r.ok ? null : r.error);
    if (r.ok) update(r.account);
    return r.ok;
  };
  const open = (id: string, symbol: string) => {
    setPicked(id);
    if ((PAPER_MARKETS as readonly string[]).includes(symbol)) setMarket(symbol as PaperMarket);
  };
  const leave = () => {
    setPicked(null);
    setError(null);
  };

  const place = () => {
    const size = parseLooseNumber(amount) ?? NaN;
    const placed = apply(
      placeOrder(account, { symbol: market, side, type, price: type === "limit" ? (numOrNull(price) ?? NaN) : null, stop: numOrNull(stop), target: numOrNull(target), size: sizeBy === "risk" ? { risk: size } : { notional: size } }, marks, Date.now()),
    );
    if (!placed) return;
    setPrice("");
    setStop("");
    setTarget("");
    setArmed("stop");
  };

  const onPick = (p: number) => {
    if (!armed) return;
    const v = String(p);
    if (item) (armed === "target" ? setEditTarget : setEditStop)(v);
    else if (armed === "price") setPrice(v);
    else if (armed === "stop") setStop(v);
    else setTarget(v);
    // Stop first, then the target: two clicks draw the trade.
    setArmed(armed === "price" ? "stop" : armed === "stop" ? "target" : armed);
  };

  // The chart's bars, with the forming one moved to the live price.
  const candles = useMemo(() => {
    const list = bars.data?.market === market && bars.data.tf === tf ? bars.data.candles : [];
    if (!list.length || mark == null) return list;
    const last = list[list.length - 1];
    return [...list.slice(0, -1), { ...last, c: mark, h: Math.max(last.h, mark), l: Math.min(last.l, mark) }];
  }, [bars.data, market, tf, mark]);

  const lines = useMemo(() => {
    const out: PaperLine[] = [];
    const up = upColor();
    const down = downColor();
    const add = (p: number | null, color: string, title: string, style: PaperLine["style"]) => {
      if (p != null && Number.isFinite(p) && p > 0) out.push({ price: p, color, title, style });
    };
    const faint = (c: string, on: boolean) => (on ? c : `${c}66`);
    for (const p of account.positions) {
      if (p.symbol !== market) continue;
      const mine = p.id === picked;
      const on = !picked || mine;
      add(p.entry, faint(ENTRY, on), p.side, "solid");
      add(mine ? numOrNull(editStop) : p.stop, faint(down, on), "stop", "solid");
      add(mine ? numOrNull(editTarget) : p.target, faint(up, on), "target", "solid");
    }
    for (const o of account.orders) {
      if (o.symbol !== market) continue;
      const mine = o.id === picked;
      const on = !picked || mine;
      add(o.price, faint(ENTRY, on), `${o.side} limit`, "dashed");
      add(mine ? numOrNull(editStop) : o.stop, faint(down, on), "stop", "dashed");
      add(mine ? numOrNull(editTarget) : o.target, faint(up, on), "target", "dashed");
    }
    if (!picked) {
      if (type === "limit") add(numOrNull(price), ENTRY, "limit", "dotted");
      add(numOrNull(stop), down, "stop", "dotted");
      add(numOrNull(target), up, "target", "dotted");
    }
    return out;
  }, [account.positions, account.orders, market, picked, editStop, editTarget, type, price, stop, target]);

  const equity = paperEquity(account, marks);
  const figure = (p: PaperPosition): { text: string; tone: "gain" | "loss" | "muted" } => {
    const m = marks[p.symbol];
    if (m == null) return { text: "—", tone: "muted" };
    const r = openR(p, m);
    return r != null ? { text: fmtR(r, 1), tone: toneOf(Math.round(r * 10)) } : { text: fmtMoney(openPnl(p, m)), tone: toneOf(Math.round(openPnl(p, m) * 100)) };
  };
  const away = (o: PaperOrder): string => {
    const m = marks[o.symbol];
    return m == null ? "—" : `${(Math.abs(m - o.price) / m * 100).toFixed(1)}%`;
  };
  const done = (t: PaperTrade) => (t.r != null ? fmtR(t.r, 1) : fmtMoney(t.pnl));

  return (
    <div className="space-y-3" data-testid="page-paper">
      <div className="flex flex-wrap items-center gap-2">
        <Seg value={market} options={PAPER_MARKETS.map((m) => [m, m] as const)} onChange={(m) => (setMarket(m), setError(null))} testId="paper-market" />
        <Seg value={tf} options={PAPER_TFS.map((t) => [t, t] as const)} onChange={setTf} testId="paper-tf" />
        <div className="ml-auto flex items-center gap-1.5">
          <span className="font-mono text-lg font-semibold tabular-nums" title="Paper account" data-testid="paper-equity">
            {fmtAmount(equity, 2)}
          </span>
          <ConfirmButton onConfirm={() => (reset(), leave())} ask="Reset?" label={`Reset to ${fmtAmount(PAPER_START, 0)}`} testId="paper-reset">
            <RotateCcw className="h-3.5 w-3.5" />
          </ConfirmButton>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_260px]">
        <PaperChart id={`${market}:${tf}`} candles={candles} lines={lines} onPick={onPick} picking={armed} />

        <div className="space-y-3">
          {item ? (
            <div className="space-y-2 rounded-md border border-border/70 bg-card p-3" data-testid="paper-edit">
              <div className="flex items-center gap-2 text-xs">
                <span className={`h-4 w-[3px] rounded-full ${item.side === "long" ? "bg-gain" : "bg-loss"}`} />
                <span className="font-medium">{item.symbol}</span>
                <span className="text-muted-foreground">{item.side}</span>
                <button type="button" onClick={leave} aria-label="Back to the ticket" title="Back to the ticket" className="ml-auto text-muted-foreground hover:text-foreground" data-testid="paper-edit-leave">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <PriceField label="Stop" value={editStop} onChange={setEditStop} armed={armed === "stop"} onArm={() => setArmed("stop")} testId="paper-edit-stop" />
              <PriceField label="Target" value={editTarget} onChange={setEditTarget} armed={armed === "target"} onArm={() => setArmed("target")} testId="paper-edit-target" />
              <div className="flex gap-2 pt-1">
                <Button size="sm" className="h-8 flex-1 text-xs" onClick={() => apply(amend(account, item.id, { stop: numOrNull(editStop), target: numOrNull(editTarget) }, marks))} data-testid="paper-edit-save">
                  Save
                </Button>
                <Button size="sm" variant="outline" className="h-8 flex-1 text-xs" onClick={() => apply(pos ? closePosition(account, pos.id, marks, Date.now()) : cancelOrder(account, item.id))} data-testid="paper-edit-close">
                  {pos ? "Close" : "Cancel"}
                </Button>
              </div>
              {error && <div className="text-[11px] text-loss" data-testid="paper-error">{error}</div>}
            </div>
          ) : (
            <div className="space-y-2 rounded-md border border-border/70 bg-card p-3" data-tour="paper-ticket" data-testid="paper-ticket">
              <Seg value={side} options={[["long", "Long"], ["short", "Short"]] as const} onChange={setSide} testId="paper-side" />
              <Seg value={type} options={[["market", "Market"], ["limit", "Limit"]] as const} onChange={(t) => (setType(t), setArmed(t === "limit" ? "price" : "stop"))} testId="paper-type" />
              {type === "limit" && <PriceField label="Price" value={price} onChange={setPrice} armed={armed === "price"} onArm={() => setArmed("price")} testId="paper-price" />}
              <PriceField label="Stop" value={stop} onChange={setStop} armed={armed === "stop"} onArm={() => setArmed("stop")} testId="paper-stop" />
              <PriceField label="Target" value={target} onChange={setTarget} armed={armed === "target"} onArm={() => setArmed("target")} testId="paper-target" />
              <div className="flex items-center gap-2 text-xs">
                <button type="button" onClick={() => setSizeBy(sizeBy === "risk" ? "notional" : "risk")} title={sizeBy === "risk" ? "Dollars lost at the stop. Click to size in dollars bought" : "Dollars bought. Click to size by risk"} className="w-12 shrink-0 text-left text-primary hover:underline" data-testid="paper-size-by">
                  {sizeBy === "risk" ? "Risk" : "Size"}
                </button>
                <input value={amount} onChange={(e) => setAmount(e.target.value)} onFocus={() => setArmed(null)} inputMode="decimal" autoComplete="off" className="h-8 w-full min-w-0 rounded-md border border-border/70 bg-background px-2 text-right font-mono text-[13px] outline-none" data-testid="paper-amount" />
              </div>
              <Button size="sm" className="h-8 w-full text-xs" onClick={place} disabled={mark == null} data-testid="paper-place">
                {side === "long" ? "Buy" : "Sell"} {market}
              </Button>
              {error && <div className="text-[11px] text-loss" data-testid="paper-error">{error}</div>}
            </div>
          )}

          {account.positions.length > 0 && (
            <Group name="Open">
              {account.positions.map((p) => {
                const f = figure(p);
                return <Row key={p.id} side={p.side} symbol={p.symbol} figure={f.text} tone={f.tone} selected={p.id === picked} onClick={() => open(p.id, p.symbol)} testId={`paper-position-${p.id}`} />;
              })}
            </Group>
          )}
          {account.orders.length > 0 && (
            <Group name="Waiting">
              {account.orders.map((o) => (
                <Row key={o.id} side={o.side} symbol={o.symbol} figure={away(o)} tone="muted" selected={o.id === picked} onClick={() => open(o.id, o.symbol)} testId={`paper-order-${o.id}`} />
              ))}
            </Group>
          )}
          {account.history.length > 0 && (
            <Group name="Closed">
              {account.history.slice(0, 8).map((t) => (
                <Row key={`${t.id}-${t.closedAt}`} side={t.side} symbol={t.symbol} figure={done(t)} tone={toneOf(t.pnl)} testId={`paper-closed-${t.id}`} />
              ))}
            </Group>
          )}
        </div>
      </div>
    </div>
  );
}
