import { TradeLine, tradeButton } from "@/components/trade-line";
import { coachSetup } from "@/lib/call-progress";
import { AuditButton } from "./audit";
import { CallLinks } from "./call-links";
import { SymbolIcon } from "@/components/symbol-icon";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { useLayout } from "@/lib/layout";
import { Fragment, useMemo, useState } from "react";
import { downColor, upColor } from "@/lib/chart-theme";
import { CARRY_DAYS, INST_NAME, biasText, coachName, coachShort, lastPrice, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { coachRoles, deskAhead, deskDaily, deskSignals, postedRR, tradingViewSymbol, type AheadBlock } from "@shared/call-sheet-desk";
import { isInferred, entryAway, entryRange, postedMark, tradeStart } from "@shared/call-sheet-trades";
import { type CallSheet } from "@/lib/call-sheet";
import CallChart, { type ChartLevel, type ChartMark } from "./call-chart";
import { BiasBadge, CARD, CHIP, CallLink, CoachTag, CopyForTv, LABEL, TerminalLink, LeadLine, LevelLadder, MINI, Plan, ResultR, SideBadge, StatusBadge, chartLevels, fmtDay, fmtWhen, triggerLevel } from "./bits";
import { NearBar, NewsCard, RunningTrades, type CallPage } from "./chrome";
import { TradeUnfold } from "./traders";
import { useUnfold } from "./unfold";
import { sortedVideos, videoStatus, type VideoDoc } from "@shared/call-sheet-stats";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a symbol, a coach, a trade. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
  /** The page's own state: the day shown, what is new. Given to the desk and the symbols. */
  page?: CallPage;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function TradingViewLink({ k, src }: { k: string; src?: string }) {
  const sym = tradingViewSymbol(k, src);
  if (!sym) return null;
  return (
    <a href={`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}`} target="_blank" rel="noreferrer" className="text-xs font-medium text-primary hover:underline">
      Open in TradingView ↗
    </a>
  );
}

/** A coach's live trade to copy: entry, stop and target exactly as posted, drawn on the price they belong to. */
function SignalCard({ ctx, t:sheet, isNew, open, onToggle }: { ctx: CallCtx; t: CoachTrade; isNew: boolean; open: boolean; onToggle: () => void }) {
  const focus = useLayout().version === "v5";
  const t = focus ? coachSetup(sheet) : sheet;
  const k = t.instrument || "";
  const rr = postedRR(t);
  const modeled = (["entry","stop","target"] as const).some(key=>isInferred(t,key));
  const px = lastPrice(ctx.candles, k);
  // How far price is from the limit, as one number.
  const range = entryRange(t);
  const off = px != null ? entryAway(t, px) : null;
  const away = off == null ? "" : range && off === 0 ? "in range" : `${(off * 100).toFixed(1)}% away`;
  const lines = useMemo<ChartLevel[]>(
    () =>
      (
        [
          ["Entry", t.entry, "#b2b5be", false],
          ["Stop", t.stop, downColor(), true],
          ["Target", t.target, upColor(), true],
        ] as [string, unknown, string, boolean][]
      )
        .filter((x): x is [string, number, string, boolean] => isNum(x[1]))
        .map(([title, price, color, dashed]): ChartLevel => (title === "Entry" && range ? { title, price: range.lo, priceHigh: range.hi, color, fill: "zone" } : { title, price, color, dashed, strong: !dashed }))
        .concat(triggerLevel(t) ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t.entry, range?.lo, range?.hi, t.stop, t.target, t.triggerPrice, t.triggerDir, t.targets],
  );
  return (
    <article className={focus ? "min-w-0" : `${CARD} flex min-w-0 flex-col gap-2`} data-testid={`call-signal-${t.id}`}>
      <button type="button" onClick={onToggle} aria-expanded={open} className={focus ? tradeButton : "flex flex-wrap items-center gap-x-2 rounded text-left hover:bg-secondary/50"}>
        {focus ? <TradeLine symbol={k || "Trade"} side={t.side}
          source={<>{isNew && <span className="text-primary">New</span>}<CoachTag ctx={ctx} id={t.source} short /><CallLinks id={t.id} t={sheet} /></>}
          range={!open && <TradeRange order={range && px != null ? Math.min(range.hi, Math.max(range.lo, px)) : t.entry} mark={px} stop={t.stop} target={t.target} short={t.side === "short"} />}
          amount={<EntryGap entry={t.entry} mark={px} zone={range} />}
          result={rr ? <b title={modeled ? "Inferred level · modeled reward to risk" : "Planned reward to risk"}>{modeled && "≈ "}{rr.toFixed(1)}R</b> : "—"}
        /> : <>
        {isNew && <span className="h-1.5 w-1.5 rounded-full bg-primary" title="New" />}
        <CoachTag ctx={ctx} id={t.source} short />
        <b className="text-sm">{k || "Trade"}</b>
        <SideBadge side={t.side} />
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{away}</span>
        {rr ? <b className="text-xs tabular-nums">{rr.toFixed(1)}R</b> : null}
        </>}
      </button>
      {!focus && (
        <>
          <LeadLine t={t} className="text-[13px] font-medium" />
          <CallChart chartTimeframe={t.chartTimeframe} symbol={k} candles={ctx.candles[k]} levels={lines} marks={postedMark(t) ? [postedMark(t) as ChartMark] : undefined} height={200} from={tradeStart(t) / 1000} slot="signal" note="" testId={`call-chart-signal-${t.id}`} extra={<CopyForTv ctx={ctx} symbol={k} levels={[]} trades={[t]} title={coachName(ctx, t.source)} />} />
        </>
      )}
    </article>
  );
}

function Signals({ ctx, page, go }: { ctx: CallCtx; page?: CallPage; go: SectionProps["go"] }) {
  const [all, setAll] = useState(false);
  const u = useUnfold();
  const sig = useMemo(() => deskSignals(ctx), [ctx]);
  // Trades still waiting for their fill: a limit the coach set. Filled ones are the running trades above.
  const cards = sig.cards.filter((t) => t.status === "planned");
  const thin = sig.thin.filter((t) => t.status === "planned");
  const focus = useLayout().version === "v5";
  if (focus && !cards.length && !thin.length) return null;
  const N = 6;
  const shown = all ? cards : cards.slice(0, N);
  return (
    <section id="d-signals" className="flex scroll-mt-4 flex-col gap-3" data-testid="calls-desk-signals">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Waiting to fill</h2>
        <p className="text-xs text-muted-foreground">{cards.length}</p>
      </div>
      {cards.length ? (
        <>
          <div className={focus ? "flex min-w-0 flex-col divide-y divide-border" : "grid grid-flow-row-dense gap-3 lg:grid-cols-2"}>
            {shown.map((t) => (
              <Fragment key={t.id}>
                <SignalCard ctx={ctx} t={t} isNew={!!page?.newTrades.has(t.id)} open={u.id === t.id} onToggle={() => u.toggle(t.id)} />
                {u.id === t.id && <TradeUnfold ctx={ctx} t={t} go={go} />}
              </Fragment>
            ))}
          </div>
          {cards.length > N && (
            <button type="button" className={`${MINI} self-start`} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${cards.length - N} more`}
            </button>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">Nothing waiting.</p>
      )}
      {thin.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Also waiting: {thin.length} older than a week or without an entry price</summary>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {thin.slice(0, 24).map((t) => (
              <span key={t.id} className="inline-flex items-center gap-1">
                {coachShort(ctx, t.source)}
                <button type="button" className="font-semibold hover:underline" aria-expanded={u.id === t.id} onClick={() => u.toggle(t.id)}>
                  {t.instrument || "trade"}
                </button>
                <SideBadge side={t.side} />
              </span>
            ))}
          </p>
          {thin.slice(0, 24).map((t) => u.id === t.id && <TradeUnfold key={t.id} ctx={ctx} t={t} go={go} />)}
        </details>
      )}
    </section>
  );
}

/** The daily coaches' bias and levels for the day, a symbol at a time, each on its chart. */
function Daily({ ctx, day, ids, go }: { ctx: CallCtx; day: string; ids: string[]; go: SectionProps["go"] }) {
  const [sym, setSym] = useState<string | null>(null);
  const daily = useMemo(() => deskDaily(ctx, day, ids), [ctx, day, ids]);
  const who = ids.map((id) => coachName(ctx, id)).join(", ");
  if (!ids.length) return null;
  if (!daily.picks.length)
    return (
      <section id="d-today" className="flex scroll-mt-4 flex-col gap-2" data-testid="calls-desk-today">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-base font-semibold">Today</h2>
          <p className="text-xs text-muted-foreground">{who}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          No daily call from {who} in the last {CARRY_DAYS} days.
        </p>
      </section>
    );
  const k = sym && daily.keys.includes(sym) ? sym : daily.keys[0];
  const last = lastPrice(ctx.candles, k);
  return (
    <section id="d-today" className="flex scroll-mt-4 flex-col gap-3" data-testid="calls-desk-today">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Today</h2>
        <p className="text-xs text-muted-foreground">Daily bias and levels · {who}</p>
      </div>
      <div className="flex flex-wrap gap-1">
        {daily.keys.map((x) => (
          <button key={x} type="button" className={CHIP} aria-pressed={x === k} onClick={() => setSym(x)} data-testid={`button-desk-sym-${x}`}>
            {x}
          </button>
        ))}
      </div>
      {daily.picks
        .filter((p) => p.it.instrument === k)
        .map((p) => {
          const at = p.it.at ?? p.call.at;
          const drawn = chartLevels(ctx, k, p.levels, { single: true, callAt: at, callDate: p.call.date });
          return (
            <div key={p.src} className={`${CARD} flex flex-col gap-3`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <CoachTag ctx={ctx} id={p.src} />
                <BiasBadge bias={p.it.bias} />
                {p.call.date < day && <span className="text-[11px] text-muted-foreground">From {fmtDay(p.call.date)}</span>}
                {at && <span className="text-[11px] text-muted-foreground">{fmtWhen(Date.parse(at))}</span>}
              </div>
              <div className="flex flex-col gap-1.5">
                <Plan context={p.it.context} plan={p.it.plan} lead={p.it.lead} />
            <AuditButton call id={p.call.id} instrument={p.it.instrument} />
              </div>
              <CallChart key={p.call.id+k} chartTimeframe={p.it.chartTimeframe} symbol={k} candles={ctx.candles[k]} levels={drawn.levels} marks={drawn.marks} height={420} slot="daily" note={`${coachName(ctx, p.src)}'s levels only.`} testId={`call-chart-daily-${k}`} />
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={CHIP} onClick={() => go("symbols", k)}>
                    All coaches on {k} →
                  </button>
                  <TradingViewLink k={k} src={ctx.candles[k]?.src} />
                  <CopyForTv ctx={ctx} symbol={k} levels={p.levels} title={coachName(ctx, p.src)} />
        <TerminalLink symbol={k} />
                  <CallLink link={p.call.link} format={p.call.format} />
                </div>
              </div>
              {p.levels.length > 0 && ctx.candles[k]?.t?.length ? (
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    The {p.levels.length} levels on this chart as a list ({p.key} key) · the same ones your TradingView indicator draws
                  </summary>
                  <div className="mt-2">
                    <LevelLadder ctx={ctx} k={k} levels={p.levels} last={last} />
                  </div>
                </details>
              ) : null}
            </div>
          );
        })}
    </section>
  );
}

function AheadCard({ ctx, block, go }: { ctx: CallCtx; block: AheadBlock; go: SectionProps["go"] }) {
  const [open, setOpen] = useState(false);
  const N = 5;
  const k = block.k;
  const last = lastPrice(ctx.candles, k);
  const lv = open ? block.levels : block.levels.slice(0, N);
  const drawn = useMemo(() => chartLevels(ctx, k, lv), [ctx, k, lv]);
  const has = !!ctx.candles[k]?.t?.length;
  return (
    <div className={`${CARD} flex min-w-0 flex-col gap-2`} data-testid={`calls-ahead-${k}`}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-sm font-semibold">
          <button type="button" className="hover:underline" onClick={() => go("symbols", k)}>
            {INST_NAME[k] ?? k}
          </button>
        </h3>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {block.levels.length} open {block.levels.length === 1 ? "setup" : "setups"}
          {block.levels.length > N && !open ? `, nearest ${N} shown` : ""}
        </span>
      </div>
      <CallChart symbol={k} candles={ctx.candles[k]} levels={drawn.levels} marks={[]} height={260} slot="ahead" testId={`call-chart-ahead-${k}`} extra={<CopyForTv ctx={ctx} symbol={k} levels={lv} title="setups ahead" />} />
      {has ? (
        <LevelLadder ctx={ctx} k={k} levels={lv} last={last} tag quietOutcome />
      ) : (
        <ul className="list-disc pl-4 text-xs">
          {lv.map((l, i) => (
            <li key={i}>
              {coachShort(ctx, l.src)} · {l.label || "Level"}
              {typeof l.idea === "string" && l.idea ? ` · ${l.idea}` : ""}
            </li>
          ))}
        </ul>
      )}
      {block.levels.length > N && (
        <button type="button" className={`${MINI} self-start`} onClick={() => setOpen(!open)}>
          {open ? "Show only the nearest" : `Show all ${block.levels.length}`}
        </button>
      )}
      {block.says.map((s) => (
        <details key={s.src} className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {coachName(ctx, s.src)} · {biasText(s.it.bias)} · plan from {fmtDay(s.call.date)}
          </summary>
          <div className="mt-1 flex flex-col gap-1">
            <Plan context={s.it.context} plan={s.it.plan} lead={s.it.lead} />
            <AuditButton call id={s.call.id} instrument={s.it.instrument} />
          </div>
        </details>
      ))}
    </div>
  );
}

function Ahead({ ctx, day, daily, outlook, go }: { ctx: CallCtx; day: string; daily: string[]; outlook: string[]; go: SectionProps["go"] }) {
  const blocks = useMemo(() => deskAhead(ctx, day, daily, outlook), [ctx, day, daily, outlook]);
  if (!outlook.length) return null;
  const who = outlook.map((id) => coachName(ctx, id)).join(" and ");
  return (
    <section id="d-ahead" className="flex scroll-mt-4 flex-col gap-3" data-testid="calls-desk-ahead">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Ahead</h2>
        <p className="text-xs text-muted-foreground">{blocks.length ? `Levels and how to trade them, called in advance · ${who} · nearest to price first` : who}</p>
      </div>
      {blocks.length ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {blocks.map((b) => (
            <AheadCard key={b.k} ctx={ctx} block={b} go={go} />
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No open setup called ahead in the last 10 days.</p>
      )}
    </section>
  );
}

/** Trades closed in the last day and a half: what just finished, under the running ones. */
function JustClosed({ ctx, go }: { ctx: CallCtx; go: SectionProps["go"] }) {
  const { closed } = useMemo(() => deskSignals(ctx), [ctx]);
  const focus = useLayout().version === "v5";
  const u = useUnfold();
  if (!closed.length) return null;
  return (
      <div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className={LABEL}>Closed in the last day and a half</span>
          {closed.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1">
              <StatusBadge status={t.status} />
              {coachShort(ctx, t.source)}
              <button type="button" className="font-semibold hover:underline" aria-expanded={u.id === t.id} onClick={() => u.toggle(t.id)}>
                {t.instrument || "trade"}
              </button>
              <ResultR t={t} />
              {focus && <CallLinks id={t.id} t={t} linked />}
            </span>
          ))}
        </p>
        {closed.map((t) => u.id === t.id && <TradeUnfold key={t.id} ctx={ctx} t={t} go={go} />)}
      </div>
  );
}

/** Videos to watch: the new ones still to decide on, then the watch list, newest first. */
function VideosToWatch({ sheet, go }: { sheet: SectionProps["sheet"]; go: SectionProps["go"] }) {
  const ctx = sheet.ctx;
  const list = useMemo(() => sortedVideos((sheet.data?.videos ?? []) as VideoDoc[], ctx).filter((v) => ["new", "queue"].includes(videoStatus(v))), [sheet.data?.videos, ctx]);
  return (
    <section className={`${CARD} flex flex-col gap-2`} data-testid="calls-desk-videos">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Videos to watch</h2>
        <p className="text-xs text-muted-foreground">{list.length || ""}</p>
        <button type="button" className={`${MINI} ml-auto`} onClick={() => go("videos")}>
          All videos →
        </button>
      </div>
      {list.slice(0, 6).map((v) => (
        <div key={v.id} className="flex flex-col gap-0.5 border-b border-border/60 pb-2 last:border-0 last:pb-0">
          <span className="flex flex-wrap items-center gap-x-2 text-xs">
            {v.source && <CoachTag ctx={ctx} id={v.source} />}
            {typeof v.url === "string" && /^https:\/\//.test(v.url) ? (
              <a href={v.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                {v.title || "Video"} ↗
              </a>
            ) : (
              <span className="font-medium">{v.title || "Video"}</span>
            )}
            <span className="text-[11px] text-muted-foreground">{videoStatus(v) === "queue" ? "on your list" : "new"}</span>
          </span>
          {typeof v.tldr === "string" && v.tldr && <p className="line-clamp-2 text-xs text-muted-foreground">{v.tldr}</p>}
        </div>
      ))}
    </section>
  );
}

/* The desk's parts, in the reader's order: what is new first unless they moved it. Kept on this device. */
const PARTS = ["news", "running", "closed", "signals", "videos", "near", "levels"] as const;
type Part = (typeof PARTS)[number];
const PART_NAME: Record<Part, string> = { news: "New", running: "Open trades", closed: "Just closed", signals: "Waiting to fill", videos: "Videos", near: "Near a level", levels: "Levels" };
const ORDER_KEY = "edgeline.calls.desk-order";
function readOrder(): Part[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
    const kept = (Array.isArray(raw) ? raw : []).filter((x): x is Part => PARTS.includes(x));
    // A part added since the order was saved goes at the end.
    return [...kept, ...PARTS.filter((x) => !kept.includes(x))];
  } catch {
    return [...PARTS];
  }
}

/** The desk: what is new, the running trades, the limits waiting, and the day's levels. */
export default function DeskSection({ sheet, go, page }: SectionProps) {
  const { ctx } = sheet;
  const meta = sheet.data?.meta ?? {};
  const day = page?.day ?? "";
  const daily = useMemo(() => coachRoles(meta, ctx, "daily"), [meta, ctx]);
  const outlook = useMemo(() => coachRoles(meta, ctx, "outlook"), [meta, ctx]);
  const [levelsOpen, setLevelsOpen] = useState(false);
  const [order, setOrder] = useState(readOrder);
  const [arranging, setArranging] = useState(false);
  const move = (id: Part, by: number) => {
    const i = order.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(next));
    } catch {
      /* not kept */
    }
  };
  const parts: Record<Part, React.ReactNode> = {
    news: page ? <NewsCard sheet={sheet} page={page} go={go} /> : null,
    running: page ? <RunningTrades sheet={sheet} page={page} go={go} /> : null,
    closed: <JustClosed ctx={ctx} go={go} />,
    signals: <Signals ctx={ctx} page={page} go={go} />,
    videos: <VideosToWatch sheet={sheet} go={go} />,
    near: <NearBar sheet={sheet} go={go} />,
    levels:
      day && (daily.length > 0 || outlook.length > 0) ? (
        <details className={CARD} data-testid="calls-desk-levels" onToggle={(e) => setLevelsOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="cursor-pointer text-sm font-semibold">Levels: today and ahead</summary>
          {/* Drawn only once opened: folded, its charts were still being built at zero size. */}
          {levelsOpen && (
            <div className="mt-3 flex flex-col gap-6">
              <Daily ctx={ctx} day={day} ids={daily} go={go} />
              <Ahead ctx={ctx} day={day} daily={daily} outlook={outlook} go={go} />
            </div>
          )}
        </details>
      ) : null,
  };
  return (
    <div className="flex flex-col gap-5" data-testid="calls-desk">
      {arranging ? (
        <ol className={`${CARD} flex flex-col gap-1`} data-testid="calls-desk-arrange">
          {order.map((id, i) => (
            <li key={id} className="flex items-center gap-2 text-sm">
              <span className="w-4 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="flex-1">{PART_NAME[id]}</span>
              <button type="button" disabled={i === 0} onClick={() => move(id, -1)} className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-30" aria-label={`Move ${PART_NAME[id]} up`} data-testid={`button-desk-up-${id}`}>
                ↑
              </button>
              <button type="button" disabled={i === order.length - 1} onClick={() => move(id, 1)} className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-30" aria-label={`Move ${PART_NAME[id]} down`} data-testid={`button-desk-down-${id}`}>
                ↓
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      {order.map((id) => (
        <Fragment key={id}>{parts[id]}</Fragment>
      ))}
      <button type="button" onClick={() => setArranging((x) => !x)} className="self-end text-xs text-primary hover:underline" data-testid="button-desk-arrange">
        {arranging ? "Done" : "Change the order"}
      </button>
    </div>
  );
}
