/**
 * The order side of the Terminal on a Hyperliquid market: a ticket sized by risk, and the trades of this market
 * that wait or run, each managed from its own panel. The prices are lines on the chart (dragged there, typed
 * here); a send always takes two clicks, the second on a button that says exactly what goes.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { fmtAmount } from "@shared/metrics";
import type { TradeWithTags } from "@shared/schema";
import { currentStop } from "@shared/stops";
import { levelInstruments } from "@shared/terminal-levels";
import type { Level, LevelField } from "@/components/chart-levels";
import { useAllTrades } from "@/lib/data";
import { useHlAct, useHlKey, useHlPreview, useHlSend, useHlStatus, type HlPlanIn } from "@/lib/terminal-hl";
import { useToast } from "@/hooks/use-toast";
import { sendOwnitTicket, useOwnitBridge } from "@/lib/ownit-bridge";
import type { TradeSetup } from "@/lib/trade-setup";
import { X } from "lucide-react";

const n = (s: string): number | null => {
  const v = Number(s);
  return s.trim() !== "" && Number.isFinite(v) && v > 0 ? v : null;
};
const said = (err: any) => String(err?.message ?? err).replace(/^\d+:\s*/, "").replace(/^\{"message":"(.*)"\}$/, "$1").slice(0, 220);
const RISK_KEY = "edgeline.terminal.hl-risk.v1";

export interface HlDeskHandle {
  /** A line dragged on the chart. */
  onLevel: (field: LevelField, price: number, done: boolean) => void;
}

const field = "w-full rounded border border-border/60 bg-background px-2 py-1 text-right font-mono text-[13px] outline-none focus:border-primary";
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2 text-[12px] text-muted-foreground">
    {label}
    {children}
  </label>
);

export type PlanBox = { side: "long" | "short"; entry: number; stop: number; target: number | null };

export const HlDesk = forwardRef<
  HlDeskHandle,
  {
    coin: string;
    last: number | null;
    onLines: (l: Level[]) => void;
    /** A trade handed over to be set up (a drawn long or short, the AI's version, one read off a pasted chart); n tells two hand-overs apart. */
    setup: (TradeSetup & { n: number }) | null;
    /** The trade to draw as a position box on the chart: the ticket's, or the one picked to manage. */
    onBox: (b: PlanBox | null) => void;
  }
>(function HlDesk({ coin, last, onLines, setup, onBox }, ref) {
  const { toast } = useToast();
  const status = useHlStatus();
  const acct = status.data?.accounts[0] ?? null;
  const journal = useAllTrades().data;
  const names = useMemo(() => levelInstruments("hyperliquid", coin), [coin]);
  // This market's trades on this account that wait or run, newest first.
  const mine = useMemo(
    () => (journal ?? []).filter((t) => acct && t.account === acct.name && (t.status === "pending" || t.status === "open") && names.includes(t.symbol.toUpperCase())).sort((a, b) => b.entryTime.localeCompare(a.entryTime)),
    [journal, acct, names],
  );
  const [picked, setPicked] = useState<number | null>(null);
  const live = mine.find((t) => t.id === picked) ?? null;
  useEffect(() => setPicked(null), [coin]);

  const [long, setLong] = useState(true);
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [risk, setRisk] = useState(() => localStorage.getItem(RISK_KEY) ?? "100");
  const [sure, setSure] = useState(false);
  // The ticket is out of sight until a trade is handed to it ("set it up"): it opens filled in, the risk left to choose.
  const [open, setOpen] = useState(false);
  // What a drawn position handed over: while the ticket still holds exactly that, the drawing is the box on the chart.
  const drawn = useRef<string | null>(null);
  useEffect(() => {
    setEntry("");
    setStop("");
    setTarget("");
    setOpen(false);
    drawn.current = null;
  }, [coin]);
  useEffect(() => {
    if (!setup) return;
    const v = (x: number) => String(Number(x.toPrecision(7)));
    setLong(setup.side === "long");
    setEntry(v(setup.entry));
    setStop(v(setup.stop));
    setTarget(setup.target != null ? v(setup.target) : "");
    drawn.current = setup.from === "drawn" ? `${v(setup.entry)}|${v(setup.stop)}|${setup.target != null ? v(setup.target) : ""}` : null;
    setPicked(null);
    setOpen(true);
  }, [setup?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Any change to the plan takes the confirm back: the second click is for exactly what the button says.
  useEffect(() => setSure(false), [long, entry, stop, target, risk, coin, picked]);
  // The side follows the stop: under the entry is a long.
  useEffect(() => {
    const e = n(entry);
    const s = n(stop);
    if (e != null && s != null && e !== s) setLong(s < e);
  }, [entry, stop]);

  const plan: HlPlanIn | null = useMemo(() => {
    const e = n(entry);
    const s = n(stop);
    const r = n(risk);
    return acct && e != null && s != null && r != null ? { account: acct.name, coin, long, entry: e, stop: s, target: n(target), risk: r } : null;
  }, [acct, coin, long, entry, stop, target, risk]);
  const preview = useHlPreview(plan);
  const p = plan ? preview.data ?? null : null;
  const send = useHlSend();
  const act = useHlAct();
  const busy = send.isPending || act.isPending;

  const run = (what: string, job: Promise<unknown>) =>
    job.then(() => toast({ title: what })).catch((err) => toast({ title: `Not done: ${what.toLowerCase()}`, description: said(err), variant: "destructive" }));

  /* The chart's lines: the selected trade's when one is picked, else the ticket's. */
  const lines = useMemo<Level[]>(() => {
    if (live) {
      const paused = !!(live as any).pausedAt;
      const waiting = live.status === "pending";
      const out: Level[] = [{ price: live.entryPrice, label: waiting ? (paused ? "entry · paused" : "entry · resting") : "entry", color: "entry", dashed: waiting, faint: paused, field: waiting ? "entryPrice" : undefined }];
      const s = currentStop(live);
      if (s != null) out.push({ price: s, label: "stop", color: "stop", dashed: waiting, faint: paused, field: "initialStop" });
      if (live.initialTarget != null) out.push({ price: live.initialTarget, label: "target", color: "target", dashed: waiting, faint: paused, field: "initialTarget" });
      return out;
    }
    const out: Level[] = [];
    if (!open) return out;
    const e = n(entry);
    const s = n(stop);
    const t = n(target);
    if (e != null) out.push({ price: e, label: `${long ? "long" : "short"} · limit`, color: "entry", dashed: true, field: "entryPrice" });
    if (s != null) out.push({ price: s, label: "stop", color: "stop", dashed: true, field: "initialStop" });
    if (t != null) out.push({ price: t, label: "target", color: "target", dashed: true, field: "initialTarget" });
    return out;
  }, [live, entry, stop, target, long, open]);
  /* The same trade as a position box, so it reads as a trade and not three lines. His own drawing is that box already. */
  const box = useMemo<PlanBox | null>(() => {
    if (live) {
      const s = currentStop(live);
      return s != null ? { side: live.direction === "long" ? "long" : "short", entry: live.entryPrice, stop: s, target: live.initialTarget ?? null } : null;
    }
    const e = n(entry);
    const s = n(stop);
    if (!open || e == null || s == null || e === s || drawn.current === `${entry}|${stop}|${target}`) return null;
    return { side: long ? "long" : "short", entry: e, stop: s, target: n(target) };
  }, [live, entry, stop, target, long, open]);
  const boxSig = box ? `${box.side}|${box.entry}|${box.stop}|${box.target}` : "";
  useEffect(() => onBox(box), [boxSig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onBox(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const sig = lines.map((l) => `${l.label}|${l.price}|${l.faint ? 1 : 0}`).join(",");
  useEffect(() => onLines(lines), [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onLines([]), []); // eslint-disable-line react-hooks/exhaustive-deps

  // A drag on a managed trade is held here until its own confirm click; on the ticket it only fills the field.
  const [drag, setDrag] = useState<{ kind: "entry" | "stop" | "target"; price: number } | null>(null);
  useEffect(() => setDrag(null), [picked]);
  useImperativeHandle(
    ref,
    () => ({
      onLevel: (f, price, done) => {
        const kind = f === "entryPrice" ? "entry" : f === "initialStop" ? "stop" : f === "initialTarget" ? "target" : null;
        if (!kind) return;
        if (live) {
          if (done) setDrag({ kind, price });
          return;
        }
        const v = String(Number(price.toPrecision(6)));
        if (kind === "entry") setEntry(v);
        else if (kind === "stop") setStop(v);
        else setTarget(v);
      },
    }),
    [live],
  );

  if (status.isLoading) return null;
  if (!acct)
    return (
      <div className="bg-card p-3 text-[12px] text-muted-foreground" data-testid="hl-desk-no-account">
        No account names a Hyperliquid wallet. Add the wallet to an account in Settings to trade from here.
      </div>
    );

  return (
    <div className="grid content-start gap-px" data-testid="hl-desk">
      {mine.length > 0 && (
        <div className="bg-card py-1" data-testid="hl-desk-trades">
          {mine.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setPicked(picked === t.id ? null : t.id)}
              className={`grid w-full grid-cols-[3px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono text-[12px] transition-colors hover:bg-secondary/60 ${picked === t.id ? "bg-secondary" : ""}`}
              data-testid={`hl-trade-${t.id}`}
            >
              <span className={`h-4 rounded-sm ${t.direction === "long" ? "bg-gain" : "bg-loss"}`} />
              <span className="truncate">
                {t.direction} {t.entryPrice}
              </span>
              <span className="text-muted-foreground">{(t as any).pausedAt ? "paused" : t.status === "pending" ? "resting" : "on"}</span>
            </button>
          ))}
        </div>
      )}

      {live ? (
        <Manage t={live} drag={drag} clearDrag={() => setDrag(null)} busy={busy} onAct={(v, what) => run(what, act.mutateAsync(v as any))} onNew={() => setPicked(null)} />
      ) : !open ? null : (
        <div className="space-y-2 bg-card p-3" data-testid="hl-ticket">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="font-medium">{coin}</span>
            <span className="text-muted-foreground">Hyperliquid · {acct.name}</span>
            <span className={`ml-auto font-mono font-semibold ${long ? "text-gain" : "text-loss"}`}>{long ? "long" : "short"}</span>
            <button type="button" onClick={() => setOpen(false)} className="text-muted-foreground hover:text-foreground" title="Put the ticket away" aria-label="Close the ticket" data-testid="hl-ticket-close">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <Row label="Entry">
            <input value={entry} onChange={(e) => setEntry(e.target.value)} inputMode="decimal" placeholder={last != null ? String(last) : ""} className={field} data-testid="hl-entry" />
          </Row>
          <Row label="Stop">
            <input value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" className={field} data-testid="hl-stop" />
          </Row>
          <Row label="Target">
            <input value={target} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className={field} data-testid="hl-target" />
          </Row>
          <Row label="Risk $">
            <input
              value={risk}
              onChange={(e) => {
                setRisk(e.target.value);
                localStorage.setItem(RISK_KEY, e.target.value);
              }}
              inputMode="decimal"
              className={field}
              data-testid="hl-risk"
            />
          </Row>
          {p && (
            <div className="grid grid-cols-3 gap-2 pt-1 text-center font-mono text-[12px]" data-testid="hl-preview">
              <span>{p.size}</span>
              <span className="text-loss">−{fmtAmount(p.loss)}</span>
              <span className="text-gain">{p.gain != null ? `+${fmtAmount(p.gain)} · ${(p.gain / (p.loss || 1)).toFixed(1)}R` : "no target"}</span>
            </div>
          )}
          {p?.problems.length ? <p className="text-[12px] text-amber-500" data-testid="hl-problems">{p.problems.join(" · ")}</p> : null}
          {preview.isError && plan && <p className="text-[12px] text-amber-500">{said(preview.error)}</p>}
          {acct.canTrade && <button
            type="button"
            disabled={!p || p.problems.length > 0 || busy || preview.isFetching}
            onClick={() => {
              if (!plan || !p) return;
              if (!sure) return setSure(true);
              setSure(false);
              void run("Order resting on Hyperliquid", send.mutateAsync({ ...plan, entry: p.entry, stop: p.stop, target: p.target }));
            }}
            className={`w-full rounded px-3 py-1.5 text-[13px] font-semibold text-white transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 hover:bg-amber-500" : "bg-primary hover:bg-primary/90"}`}
            data-testid="hl-send"
          >
            {send.isPending ? "Sending…" : sure && p ? `Confirm: ${long ? "buy" : "sell"} ${p.size} ${coin} at ${p.entry}, risk ${fmtAmount(p.loss)}` : "Send to Hyperliquid"}
          </button>}
          <OwnitSend coin={coin} long={long} plan={plan} />
        </div>
      )}
      {!acct.canTrade && open && !live && <KeyForm account={acct.name} unreadable={acct.sealedButUnreadable} />}
    </div>
  );
});

const OWNIT_RISK_KEY = "edgeline.terminal.ownit-risk.v1";
/**
 * The same plan to Ownit, at its own risk, through the add-on. Shown only where the add-on is on the page; the
 * second click says whether Ownit's own button will be pressed too (the add-on's setting) or the form only filled.
 */
function OwnitSend({ coin, long, plan }: { coin: string; long: boolean; plan: HlPlanIn | null }) {
  const { toast } = useToast();
  const bridge = useOwnitBridge();
  const [risk, setRisk] = useState(() => localStorage.getItem(OWNIT_RISK_KEY) ?? "700");
  const r = n(risk);
  const mine = useMemo(() => (plan && r != null ? { ...plan, risk: r } : null), [plan, r]);
  const preview = useHlPreview(mine);
  const p = mine ? preview.data ?? null : null;
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setSure(false), [mine]);
  const blocked = !p || p.problems.filter((x) => !/cap/.test(x)).length > 0 || p.target == null;
  return (
    <div className="space-y-2 border-t border-border/40 pt-2" data-testid="ownit-send">
      <Row label="Ownit $">
        <input
          value={risk}
          onChange={(e) => {
            setRisk(e.target.value);
            localStorage.setItem(OWNIT_RISK_KEY, e.target.value);
          }}
          inputMode="decimal"
          className={field}
          data-testid="ownit-risk"
        />
      </Row>
      {p && p.target == null && <p className="text-[12px] text-amber-500">Ownit needs a target.</p>}
      {!bridge && p && (
        <p className="text-right font-mono text-[12px]" title="Ownit has no API: without the add-on on this page, type this size into Ownit yourself" data-testid="ownit-size">
          {p.size} {coin.replace(/^.*:/, "")}
        </p>
      )}
      {bridge && <button
        type="button"
        disabled={blocked || busy || preview.isFetching}
        onClick={() => {
          if (!p || p.target == null) return;
          if (!sure) return setSure(true);
          setSure(false);
          setBusy(true);
          void sendOwnitTicket({ symbol: coin, isLong: long, entry: String(p.entry), tp: String(p.target), sl: String(p.stop), size: String(p.size) })
            .then((res) => toast({ title: res.ok ? (res.submitted ? "Ownit: order placed" : "Ownit: form filled") : "Ownit: not done", description: res.text, variant: res.ok ? undefined : "destructive" }))
            .finally(() => setBusy(false));
        }}
        className={`w-full rounded px-3 py-1.5 text-[13px] font-semibold transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 text-white hover:bg-amber-500" : "bg-secondary hover:bg-secondary/70"}`}
        data-testid="ownit-go"
      >
        {busy ? "Working on Ownit…" : sure && p ? `Confirm: ${bridge.submit ? "place" : "fill"} ${long ? "long" : "short"} ${p.size} ${coin} on Ownit, risk ${fmtAmount(p.loss)}` : bridge.submit ? "Send to Ownit" : "Fill on Ownit"}
      </button>}
    </div>
  );
}

/** One waiting or running trade: its prices to move, and for a waiting one pause, put back and cancel. */
function Manage({
  t,
  drag,
  clearDrag,
  busy,
  onAct,
  onNew,
}: {
  t: TradeWithTags;
  drag: { kind: "entry" | "stop" | "target"; price: number } | null;
  clearDrag: () => void;
  busy: boolean;
  onAct: (v: Record<string, unknown>, what: string) => void;
  onNew: () => void;
}) {
  const waiting = t.status === "pending";
  const paused = !!(t as any).pausedAt;
  const now = { entry: t.entryPrice, stop: currentStop(t), target: t.initialTarget ?? null };
  const [edit, setEdit] = useState<{ entry: string; stop: string; target: string }>({ entry: "", stop: "", target: "" });
  // A line dragged on the chart lands in its field, waiting for the confirm.
  useEffect(() => {
    if (drag) setEdit((e) => ({ ...e, [drag.kind]: String(Number(drag.price.toPrecision(6))) }));
  }, [drag]);
  const [sure, setSure] = useState<string | null>(null);
  useEffect(() => setSure(null), [edit, t.id]);
  /** First click arms the button and says what goes; the second sends it. */
  const twice = (id: string, label: string, go: () => void) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (sure !== id) return setSure(id);
        setSure(null);
        go();
      }}
      className={`rounded px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 ${sure === id ? "bg-amber-600 text-white" : "bg-secondary hover:bg-secondary/70"}`}
      data-testid={`hl-${id}`}
    >
      {sure === id ? `Confirm: ${label.toLowerCase()}` : label}
    </button>
  );
  const kinds = (waiting ? ["entry", "stop", "target"] : ["stop", "target"]) as ("entry" | "stop" | "target")[];
  return (
    <div className="space-y-2 bg-card p-3" data-testid="hl-manage">
      <div className="flex items-center gap-2 text-[12px]">
        <span className={`font-mono font-semibold ${t.direction === "long" ? "text-gain" : "text-loss"}`}>{t.direction}</span>
        <span className="font-medium">{t.symbol}</span>
        <span className="text-muted-foreground">{paused ? "paused" : waiting ? "resting" : "on"}</span>
        <button type="button" onClick={onNew} className="ml-auto text-muted-foreground hover:text-foreground" title="Close" aria-label="Close" data-testid="hl-new">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {kinds.map((k) => {
        const v = n(edit[k]);
        return (
          <div key={k} className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-2 text-[12px] text-muted-foreground">
            <span className="capitalize">{k}</span>
            <input value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} placeholder={now[k] != null ? String(now[k]) : "none"} inputMode="decimal" className={field} data-testid={`hl-move-${k}-input`} />
            {v != null && v !== now[k]
              ? twice(`move-${k}`, `Move ${k} to ${v}`, () => {
                  onAct({ act: "move", tradeId: t.id, kind: k, price: v }, `${k[0].toUpperCase()}${k.slice(1)} moved`);
                  setEdit((e) => ({ ...e, [k]: "" }));
                  clearDrag();
                })
              : <span />}
          </div>
        );
      })}
      {waiting && (
        <div className="flex flex-wrap gap-2 pt-1">
          {paused ? twice("resume", "Put the order back", () => onAct({ act: "resume", tradeId: t.id }, "Order back on the book")) : twice("pause", "Pause", () => onAct({ act: "pause", tradeId: t.id }, "Paused: order off the book"))}
          {twice("cancel", "Cancel order", () => onAct({ act: "cancel", tradeId: t.id }, "Order cancelled"))}
        </div>
      )}
    </div>
  );
}

/** The one-time step: an API wallet's key, kept sealed on the server. */
function KeyForm({ account, unreadable }: { account: string; unreadable: boolean }) {
  const { toast } = useToast();
  const save = useHlKey();
  const [key, setKey] = useState("");
  return (
    <form
      className="space-y-2 bg-card p-3 text-[12px]"
      onSubmit={(e) => {
        e.preventDefault();
        save
          .mutateAsync({ account, key })
          .then(() => {
            setKey("");
            toast({ title: "Key saved", description: "Orders can be sent from here now." });
          })
          .catch((err) => toast({ title: "Key not saved", description: said(err), variant: "destructive" }));
      }}
      data-testid="hl-key-form"
    >
      <p className="font-medium">Trade {account} from here</p>
      <p className="text-muted-foreground">
        {unreadable ? "The saved key can no longer be opened. " : ""}
        In Hyperliquid open More, API, make an API wallet and approve it, then paste the private key it shows. It can place and cancel orders and cannot withdraw. It is stored encrypted on the server and never shown again.
      </p>
      <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="API wallet private key" className={`${field} text-left`} data-testid="hl-key-input" />
      <button type="submit" disabled={key.trim().length < 64 || save.isPending} className="w-full rounded bg-primary px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-40" data-testid="hl-key-save">
        {save.isPending ? "Checking with Hyperliquid…" : "Save key"}
      </button>
    </form>
  );
}
