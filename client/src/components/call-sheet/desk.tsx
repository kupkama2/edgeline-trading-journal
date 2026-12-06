import { useMemo, useState } from "react";
import { downColor, upColor } from "@/lib/chart-theme";
import { CARRY_DAYS, INST_NAME, biasText, coachName, coachShort, fmtCallPrice, lastPrice, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { coachRoles, deskAhead, deskDaily, deskSignals, postedRR, tradingViewSymbol, type AheadBlock } from "@shared/call-sheet-desk";
import { signalState, tradeStart, tradeTime } from "@shared/call-sheet-trades";
import { setUntracked, type CallSheet } from "@/lib/call-sheet";
import CallChart, { type ChartLevel } from "./call-chart";
import { BiasBadge, CARD, CHIP, CallLink, CloseControl, CoachTag, LABEL, LevelLadder, MINI, NewBadge, NoteFold, Plan, ResultR, SideBadge, StatusBadge, ago, chartLevels, fmtDay, fmtWhen } from "./bits";
import { NearBar, NewsCard, RunningTrades, type CallPage } from "./chrome";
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
const SIG_TONE: Record<string, string> = { up: "text-bull", dn: "text-bear", warn: "text-amber-500", at: "text-sky-400", "": "text-muted-foreground" };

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
function SignalCard({ ctx, t, isNew, go }: { ctx: CallCtx; t: CoachTrade; isNew: boolean; go: SectionProps["go"] }) {
  const k = t.instrument || "";
  const [copied, setCopied] = useState<string | null>(null);
  const rr = postedRR(t);
  const s = signalState(t, ctx.candles);
  const P = (x: unknown) => (isNum(x) ? fmtCallPrice(x, k) : "–");
  const lines = useMemo<ChartLevel[]>(
    () =>
      (
        [
          ["Entry", t.entry, "#38bdf8", false],
          ["Stop", t.stop, downColor(), true],
          ["Target", t.target, upColor(), true],
        ] as [string, unknown, string, boolean][]
      )
        .filter((x): x is [string, number, string, boolean] => isNum(x[1]))
        .map(([title, price, color, dashed]) => ({ title, price, color, dashed, strong: !dashed })),
    [t.entry, t.stop, t.target],
  );
  const copy = () => {
    const text = [k, t.side, isNum(t.entry) && `entry ${t.entry}`, isNum(t.stop) && `stop ${t.stop}`, isNum(t.target) && `target ${t.target}`].filter(Boolean).join(" · ");
    const done = (ok: boolean) => {
      setCopied(ok ? "Copied" : "Select a number to copy it");
      setTimeout(() => setCopied(null), 1800);
    };
    try {
      navigator.clipboard.writeText(text).then(
        () => done(true),
        () => done(false),
      );
    } catch {
      done(false);
    }
  };
  return (
    <article className={`${CARD} flex min-w-0 flex-col gap-2`} data-testid={`call-signal-${t.id}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {isNew && <NewBadge />}
        <button type="button" className="text-sm font-semibold hover:underline" onClick={() => go("symbols", k)}>
          {k || "Trade"}
        </button>
        <SideBadge side={t.side} />
        {t.status === "planned" && <StatusBadge status="planned" />}
        <CoachTag ctx={ctx} id={t.source} />
        <span className="ml-auto text-[11px] text-muted-foreground">{ago(tradeTime(t), ctx.now)}</span>
      </div>
      {/* The numbers and their chart together: neither is shown alone. */}
      <CallChart symbol={k} candles={ctx.candles[k]} levels={lines} marks={[{ time: tradeStart(t) / 1000, color: "#38bdf8", text: "posted" }]} height={200} from={tradeStart(t) / 1000} slot="signal" note="" testId={`call-chart-signal-${t.id}`} />
      {ctx.candles[k]?.t?.length ? (
        <div className="grid grid-cols-4 gap-2 rounded-md bg-secondary/50 px-2 py-1.5 text-center">
          {(
            [
              ["Entry", P(t.entry)],
              ["Stop", P(t.stop)],
              ["Target", P(t.target)],
              ["R:R", rr ? rr.toFixed(1) : "–"],
            ] as [string, string][]
          ).map(([label, v]) => (
            <span key={label} className="flex flex-col">
              <i className="text-[11px] not-italic text-muted-foreground">{label}</i>
              <b className="select-all text-sm tabular-nums">{v}</b>
            </span>
          ))}
        </div>
      ) : null}
      <p className={`text-xs ${SIG_TONE[s.cls]}`}>{ctx.candles[k]?.t?.length ? s.txt : "Its entry, stop and target are in the copied text."}</p>
      <NoteFold text={t.note} max={120} />
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={CHIP} onClick={copy} data-testid={`button-copy-${t.id}`}>
          {copied ?? "Copy numbers"}
        </button>
        <TradingViewLink k={k} src={ctx.candles[k]?.src} />
        <button type="button" className={MINI} onClick={() => go("traders", `trade:${t.id}`)}>
          Details →
        </button>
        <CloseControl t={t} />
        <button type="button" className={MINI} onClick={() => void setUntracked(ctx, "trades", t.id, true).catch(() => undefined)}>
          Hide
        </button>
      </div>
    </article>
  );
}

function Signals({ ctx, page, go }: { ctx: CallCtx; page?: CallPage; go: SectionProps["go"] }) {
  const [all, setAll] = useState(false);
  const sig = useMemo(() => deskSignals(ctx), [ctx]);
  // Trades still waiting for their fill: a limit the coach set. Filled ones are the running trades above.
  const cards = sig.cards.filter((t) => t.status === "planned");
  const thin = sig.thin.filter((t) => t.status === "planned");
  const N = 6;
  const shown = all ? cards : cards.slice(0, N);
  return (
    <section id="d-signals" className="flex scroll-mt-4 flex-col gap-3" data-testid="calls-desk-signals">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Waiting for fill</h2>
        <p className="text-xs text-muted-foreground">{cards.length} {cards.length === 1 ? "limit" : "limits"} not filled yet · entry, stop and target as the coach posted them. Mark one filled on its page.</p>
      </div>
      {cards.length ? (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            {shown.map((t) => (
              <SignalCard key={t.id} ctx={ctx} t={t} isNew={!!page?.newTrades.has(t.id)} go={go} />
            ))}
          </div>
          {cards.length > N && (
            <button type="button" className={`${MINI} self-start`} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show ${cards.length - N} more`}
            </button>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">No coach limit waiting for a fill this week.</p>
      )}
      {thin.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Also waiting: {thin.length} older than a week or without an entry price</summary>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {thin.slice(0, 24).map((t) => (
              <span key={t.id} className="inline-flex items-center gap-1">
                {coachShort(ctx, t.source)}
                <button type="button" className="font-semibold hover:underline" onClick={() => go("traders", `trade:${t.id}`)}>
                  {t.instrument || "trade"}
                </button>
                <SideBadge side={t.side} />
              </span>
            ))}
          </p>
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
          const drawn = chartLevels(ctx, k, p.levels, { single: true, callAt: at });
          return (
            <div key={p.src} className={`${CARD} flex flex-col gap-3`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <CoachTag ctx={ctx} id={p.src} />
                <BiasBadge bias={p.it.bias} />
                {p.call.date < day && <span className="text-[11px] text-muted-foreground">From {fmtDay(p.call.date)}</span>}
                {at && <span className="text-[11px] text-muted-foreground">{fmtWhen(Date.parse(at))}</span>}
              </div>
              <CallChart symbol={k} candles={ctx.candles[k]} levels={drawn.levels} marks={drawn.marks} height={420} slot="daily" note={`${coachName(ctx, p.src)}'s levels only.`} testId={`call-chart-daily-${k}`} />
              <div className="flex flex-col gap-2">
                <Plan context={p.it.context} />
                {Array.isArray(p.it.plan) && p.it.plan.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className={LABEL}>Plan</span>
                    <Plan plan={p.it.plan} />
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={CHIP} onClick={() => go("symbols", k)}>
                    All coaches on {k} →
                  </button>
                  <TradingViewLink k={k} src={ctx.candles[k]?.src} />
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
      <CallChart symbol={k} candles={ctx.candles[k]} levels={drawn.levels} marks={[]} height={260} slot="ahead" testId={`call-chart-ahead-${k}`} />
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
            <Plan context={s.it.context} plan={s.it.plan} />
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
  if (!closed.length) return null;
  return (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className={LABEL}>Closed in the last day and a half</span>
          {closed.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1">
              <StatusBadge status={t.status} />
              {coachShort(ctx, t.source)}
              <button type="button" className="font-semibold hover:underline" onClick={() => go("traders", `trade:${t.id}`)}>
                {t.instrument || "trade"}
              </button>
              <ResultR t={t} />
            </span>
          ))}
        </p>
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
        <p className="text-xs text-muted-foreground">{list.length ? `${list.length} new or on your list` : "You're caught up."}</p>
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

/** The desk: what was called for today, the trades to copy, and the setups ahead. */
export default function DeskSection({ sheet, go, page }: SectionProps) {
  const { ctx } = sheet;
  const meta = sheet.data?.meta ?? {};
  const day = page?.day ?? "";
  const daily = useMemo(() => coachRoles(meta, ctx, "daily"), [meta, ctx]);
  const outlook = useMemo(() => coachRoles(meta, ctx, "outlook"), [meta, ctx]);
  // The desk: running trades first, then limits waiting for a fill, the news and the videos to watch. The day's levels fold away below.
  return (
    <div className="flex flex-col gap-5" data-testid="calls-desk">
      {page && <RunningTrades sheet={sheet} page={page} go={go} />}
      <JustClosed ctx={ctx} go={go} />
      <Signals ctx={ctx} page={page} go={go} />
      {page && <NewsCard sheet={sheet} page={page} go={go} />}
      <VideosToWatch sheet={sheet} go={go} />
      <NearBar sheet={sheet} go={go} />
      {day && (daily.length > 0 || outlook.length > 0) && (
        <details className={CARD} data-testid="calls-desk-levels">
          <summary className="cursor-pointer text-sm font-semibold">Levels: today and ahead</summary>
          <div className="mt-3 flex flex-col gap-6">
            <Daily ctx={ctx} day={day} ids={daily} go={go} />
            <Ahead ctx={ctx} day={day} daily={daily} outlook={outlook} go={go} />
          </div>
        </details>
      )}
    </div>
  );
}
