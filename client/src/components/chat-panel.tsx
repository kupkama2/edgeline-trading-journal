import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CHAT_ASK, takeChatAsk } from "@/lib/chat-ask";
import { readChartScreen, useHasChartScreen } from "@/lib/chart-screen";
import { ArrowUp, Check, ChevronDown, DollarSign, ImagePlus, Loader2, MessageSquarePlus, NotebookPen, Square, Trash2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PriceChart } from "@/components/screener/drawer";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { queryClient } from "@/lib/queryClient";
import { saveAiSetup } from "@/lib/ai-setup";
import { frameBatch } from "@/lib/frame-batch";
import { followsEnd } from "@/lib/follow-end";
import { useRisk } from "@/lib/venues";
import { parseLooseNumber } from "@shared/loose-number";
import { setUpTrade } from "@/lib/trade-setup";
import { useLocation } from "wouter";
import { addChatDrawings } from "@/lib/chat-drawings";
import { deskAct, type DeskAct } from "@shared/propr-desk";
import { ProprAct } from "@/components/propr-act";
import { checkProposal, proposalLines, proposalRequests, type Proposal } from "@shared/terminal-proposal";
import { apiRequest } from "@/lib/queryClient";
import { fmtAmount } from "@shared/metrics";
import { ThinkingDots } from "@/components/thinking-dots";
import { chartOf, streamChat, useChatCandles, TOOL_LABEL, useChatHome, useChatThread, useDeleteChatThread, useSaveChatNotes, type ChatBubble, type ChatSetup, type ChatChart, type ChatEffort, type ChatThread } from "@/lib/chat";

const MODEL_KEY = "edgeline.chat.model";
const CHART_KEY = "edgeline.chat.with-chart";
const EFFORT_KEY = "edgeline.chat.effort";
const EFFORT_LABEL: Record<ChatEffort, string> = { low: "Quick", medium: "Balanced", high: "Thorough" };

const STARTERS = [
  "Which coins are strongest right now, and is it their own strength or just beta?",
  "Review my open positions: what is the risk, and is anything unprotected?",
  "How have I traded this month? What is working and what is not?",
  "Suggest up to two setups from the screener, with the invalidation for each.",
];

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* fine */
  }
};

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** The turn being answered: the question, and the answer as far as it has come. */
interface Live {
  question: string;
  text: string;
  thinking: string;
  tools: { name: string; done: boolean; ok: boolean }[];
  charts: ChatChart[];
  error: string | null;
}

/** A chart the model drew: the market's candles on the timeframe, with the levels it marked. */
function ChartCard({ c }: { c: ChatChart }) {
  const q = useChatCandles(c.coin, c.timeframe);
  return (
    <div className="rounded-md border border-border/60 p-2" data-testid="chat-chart">
      <p className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted-foreground">
        <span className="font-mono font-semibold text-foreground">{c.coin}</span> {c.timeframe}
        {c.levels.map((l, i) => (
          <span key={i} className="font-mono">
            {l.label} {l.price}
          </span>
        ))}
      </p>
      {q.isLoading ? <p className="py-8 text-center text-xs text-muted-foreground">Loading the candles…</p> : q.data?.price.length ? <PriceChart data={q.data.price.slice(-200)} stop={null} levels={c.levels} /> : <p className="py-6 text-center text-xs text-muted-foreground">No candles for {c.coin}.</p>}
    </div>
  );
}

/** What the model should know about the trader, in their own words: kept on the server and sent with every question. */
function NotesButton({ notes }: { notes: string }) {
  const save = useSaveChatNotes();
  const [text, setText] = useState(notes);
  useEffect(() => setText(notes), [notes]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className={`h-8 px-2 ${notes ? "text-sky-400" : ""}`} title="What it should know about you" data-testid="chat-notes">
          <NotebookPen className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-2 text-xs">
        <p className="font-semibold">What it should know about you</p>
        <p className="text-[12px] text-muted-foreground">Your style, your rules, what you trade and what you avoid, how you want answers. It is sent with every question.</p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          maxLength={8000}
          placeholder={"e.g. I trade 4h breakouts on alts with relative strength, risk 1% a trade, never hold through CPI, and I cut winners too early."}
          className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          data-testid="chat-notes-input"
        />
        <div className="flex items-center justify-end gap-2">
          {save.isSuccess && text.trim() === notes && <span className="text-[12px] text-gain">Saved</span>}
          <Button size="sm" className="h-7 text-[12px]" disabled={save.isPending || text.trim() === notes} onClick={() => save.mutate(text)} data-testid="chat-notes-save">
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/*
 * An older bubble that is off the screen is not laid out or painted (the browser keeps its last height, or a
 * guess before it was ever seen), so a long conversation costs what is on screen, not all of it. The newest
 * are always laid out, so the end of the list, where an answer lands, never rests on a guess.
 */
const SIZED = "[contain-intrinsic-size:auto_6rem]";
const OFF_SCREEN = `[content-visibility:auto] ${SIZED}`;
const ALWAYS_DRAWN = 2;

/**
 * Drawn again only when its own message changes: not on every piece of the answer below it, nor on a key in the box.
 * So whatever else a bubble shows has to come through a hook that redraws it (`useRisk`, a query), never from storage
 * or the clock read while drawing: that would stay as it was when the bubble was first drawn.
 */
const Bubble = memo(function Bubble({ b, modelLabel, old = false }: { b: ChatBubble; modelLabel: (id?: string) => string; old?: boolean }) {
  if (b.role === "user") {
    return (
      <div className={`flex justify-end animate-in fade-in slide-in-from-bottom-2 duration-300 ${old ? OFF_SCREEN : SIZED}`} data-testid="chat-user">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary/15 px-3 py-2 text-sm">{b.text}</div>
      </div>
    );
  }
  return (
    <div className={`space-y-1.5 ${old ? OFF_SCREEN : SIZED}`} data-testid="chat-assistant">
      {b.tools.length > 0 && <ToolChips tools={b.tools.map((name) => ({ name, done: true, ok: true }))} />}
      {b.charts?.map((c, i) => <ChartCard key={i} c={c} />)}
      <Markdown text={b.text} />
      {b.setups?.map((s, i) => <SetUpRow key={i} s={s} />)}
      {b.proposals?.map((p, i) => <ProposalRow key={i} p={p} />)}
      {b.desk?.map((d) => <ProprAct key={d.id} card={d.id} act={d.act} quiet />)}
      {b.usage && (
        <p className="text-[11px] text-muted-foreground" title="Tokens read (of which served from the cache) and written, across every step of this answer">
          {modelLabel(b.model)} · {k(b.usage.input + b.usage.cached)} read{b.usage.cached ? ` (${k(b.usage.cached)} cached)` : ""} · {k(b.usage.output)} written
        </p>
      )}
    </div>
  );
});

/**
 * One line per setup an answer ended with: the market, the side, and a dollar button for his version (when the chat
 * read it off a picture) and for the chat's. A click opens the Terminal's order ticket filled in; nothing is sent.
 */
function SetUpRow({ s }: { s: ChatSetup }) {
  const [, navigate] = useLocation();
  const go = (v: { entry: number; stop: number; target: number | null }) => {
    if (!setUpTrade({ coin: s.coin, side: s.side, ...v, from: "chat" })) return;
    if (!/^#\/(terminal|continuations)/.test(window.location.hash)) navigate("/terminal");
  };
  const btn = "inline-flex items-center gap-1 rounded bg-primary px-1.5 py-0.5 font-sans text-[11px] font-medium text-white hover:bg-primary/90";
  return (
    <div className="flex items-center gap-2 font-mono text-[12px]" data-testid="chat-set-up">
      <span className={`h-4 w-[3px] rounded-sm ${s.side === "long" ? "bg-gain" : "bg-loss"}`} />
      <span>
        {s.coin.toUpperCase()} {s.side}
      </span>
      {s.mine && (
        <button type="button" className={btn} onClick={() => go(s.mine!)} title={`Set up your trade as drawn: entry ${s.mine.entry}, stop ${s.mine.stop}${s.mine.target != null ? `, target ${s.mine.target}` : ""}`} data-testid="chat-set-up-mine">
          <DollarSign className="h-3 w-3" />
          mine
        </button>
      )}
      <button type="button" className={btn} onClick={() => go(s.ai)} title={`Set up the AI's version: entry ${s.ai.entry}, stop ${s.ai.stop}${s.ai.target != null ? `, target ${s.ai.target}` : ""}`} data-testid="chat-set-up-ai">
        <DollarSign className="h-3 w-3" />
        AI
      </button>
    </div>
  );
}

/**
 * Orders and rules the chat set up, one line each, and one Arm button that says the risk it uses (his ticket's):
 * nothing is placed or armed until he clicks it. Once armed, the button says what came back.
 */
function ProposalRow({ p }: { p: Proposal }) {
  const [state, setState] = useState<{ busy: boolean; done: string | null; error: string | null }>({ busy: false, done: null, error: null });
  // What the button says is what it sends: both are this one value, and the ticket setting another redraws it.
  const risk = parseLooseNumber(useRisk("hl")) || 100;
  const places = p.orders.length + p.rules.reduce((n, r) => n + r.then.filter((a) => a.place).length, 0) + (p.peg ? 1 : 0);
  /*
   * Each request is sent at most once, whatever came back: one that failed may still have placed orders (an answer
   * lost on the way, an undo that did not go through), and a second click must never place them again. A click
   * after a failure sends only the requests not tried yet.
   */
  const tried = useRef(new Set<number>());
  const [left, setLeft] = useState<number | null>(null);
  const arm = async () => {
    setState({ busy: true, done: null, error: null });
    try {
      const status = await (await apiRequest("GET", "/api/terminal/hl/status")).json();
      const account = status?.accounts?.find((a: any) => a.canTrade)?.name;
      if (!account) throw new Error("No Hyperliquid account here can trade: save its API wallet key in the Terminal.");
      const bodies = proposalRequests(p, { account, risk });
      let armed = 0;
      for (let i = 0; i < bodies.length; i++) {
        if (tried.current.has(i)) continue;
        tried.current.add(i);
        setLeft(bodies.length - tried.current.size);
        const out = await (await apiRequest("POST", "/api/terminal/rules", { ...bodies[i], confirm: true })).json();
        armed += Array.isArray(out?.ids) ? out.ids.length : 1;
      }
      setState({ busy: false, done: `Armed${p.orders.length ? `: ${p.orders.length} placed` : ""}${armed ? `, ${armed} rule${armed > 1 ? "s" : ""}` : ""}`, error: null });
    } catch (err: any) {
      const said = String(err?.message ?? err).replace(/^\d+:\s*/, "").replace(/^\{"message":"(.*)"\}$/, "$1").slice(0, 240);
      setState({ busy: false, done: null, error: `${said}${tried.current.size ? " Look at the rules list and the venue: what was tried is not sent again." : ""}` });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["/api/terminal/rules"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/trades"] });
    }
  };
  const allTried = left === 0 && !state.busy;
  return (
    <div className="space-y-1 rounded-md border border-border/60 p-2 font-mono text-[12px]" data-testid="chat-proposal">
      {proposalLines(p).map((l, i) => (
        <div key={i} className="truncate" title={l}>
          {l}
        </div>
      ))}
      <div className="flex items-center gap-2 pt-1 font-sans">
        <button
          type="button"
          disabled={state.busy || !!state.done || (allTried && !!state.error)}
          onClick={() => void arm()}
          className="rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-white hover:bg-primary/90 disabled:opacity-50"
          title="Places the orders above now and arms the rules on the server. Nothing happens until this click."
          data-testid="chat-proposal-arm"
        >
          {state.busy ? "Arming…" : state.done ?? (state.error ? (allTried ? "Not armed" : "Arm the rest") : `Arm${places ? ` · ${fmtAmount(risk, Number.isInteger(risk) ? undefined : 2)} risk each` : ""}`)}
        </button>
        {state.error && <span className="text-[11px] text-loss">{state.error}</span>}
      </div>
    </div>
  );
}

function ToolChips({ tools }: { tools: { name: string; done: boolean; ok: boolean }[] }) {
  return (
    <div className="flex flex-wrap gap-1" data-testid="chat-tools">
      {tools.map((t, i) => (
        <span key={i} className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${t.done && !t.ok ? "border-amber-500/50 text-amber-500" : "border-border text-muted-foreground"}`}>
          {!t.done ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : t.ok ? <Check className="h-2.5 w-2.5" /> : <X className="h-2.5 w-2.5" />}
          {TOOL_LABEL[t.name] ?? t.name}
        </span>
      ))}
    </div>
  );
}

/**
 * The owner's chat, as the inside of the window in the corner: a Claude
 * model of their choosing, which reads the screener, the open positions and
 * the journal through the server's own tools and answers from them. It
 * reads; it cannot place or change a trade. It stays mounted while the
 * window is folded, so an answer being written carries on.
 */
export default function ChatPanel({ onFold, onBusy, headExtra }: { onFold: () => void; onBusy?: (busy: boolean) => void; /** Shown in the header beside the fold button (the floating window's put-back). */ headExtra?: ReactNode }) {
  const [, navigate] = useLocation();
  const home = useChatHome();
  const [threadId, setThreadId] = useState<number | null>(null);
  const thread = useChatThread(threadId);
  const del = useDeleteChatThread();
  const [model, setModel] = useState<string>(() => read(MODEL_KEY) ?? "");
  const hasChart = useHasChartScreen();
  const [withChart, setWithChart] = useState(() => read(CHART_KEY) !== "0");
  const [effort, setEffort] = useState<ChatEffort>(() => (["low", "medium", "high"].includes(read(EFFORT_KEY) ?? "") ? (read(EFFORT_KEY) as ChatEffort) : "medium"));
  const [draft, setDraft] = useState("");
  // A question from the page (a trade's "Ask"): written here, in a new conversation, for him to send or change.
  useEffect(() => {
    const take = () => {
      const text = takeChatAsk();
      if (text == null) return;
      setThreadId(null);
      setDraft(text);
    };
    take();
    window.addEventListener(CHAT_ASK, take);
    return () => window.removeEventListener(CHAT_ASK, take);
  }, []);
  // Pictures to send with the next message: pasted, dropped or picked.
  const [pics, setPics] = useState<Pic[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const takePictures = (files: Iterable<File>) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) return false;
    void Promise.all(list.slice(0, 3).map(pictureOf)).then((got) => setPics((p) => [...p, ...got.filter((g): g is Pic => g != null)].slice(-3)));
    return true;
  };
  const [live, setLive] = useState<Live | null>(null);
  const stop = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const end = useRef<HTMLDivElement | null>(null);

  const models = home.data?.models ?? [];
  // The remembered model while it is still offered; else the server's default.
  const chosen = models.some((m) => m.id === model) ? model : (home.data?.defaultModel ?? models[0]?.id ?? "");
  const offered = home.data?.models;
  const modelLabel = useCallback((id?: string) => offered?.find((m) => m.id === id)?.label ?? id ?? "", [offered]);
  const bubbles = useMemo(() => (threadId != null ? (thread.data?.messages ?? []) : []), [threadId, thread.data]);
  const answering = !!live && !live.error;

  /*
   * Follow the answer down only while the reader is at the bottom: scrolled up to read, the list stays put.
   * Whenever the list changes height (a piece of the answer, a chart that loaded, a bubble measured for the
   * first time as it comes on screen) the bottom is found again, in the browser's own layout pass.
   */
  const stick = useRef(true);
  const lastTop = useRef(0);
  useEffect(() => {
    if (!list.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) end.current?.scrollIntoView({ block: "end" });
      // Where the list now rests is not the reader's doing: only a move up from here lets go of the bottom.
      lastTop.current = list.current?.parentElement?.scrollTop ?? 0;
    });
    ro.observe(list.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => () => stop.current?.abort(), []);
  // The button in the corner shows when an answer is being written behind a folded window.
  useEffect(() => onBusy?.(answering), [answering, onBusy]);

  const send = async (text: string, chart = false) => {
    const question = text.trim();
    if (!question || answering || !chosen) return;
    // The chart on screen, when there is one and it is switched on: what it shows, and a picture of it.
    // Rating a setup always sends the chart: the setup is what is on it.
    const seen = hasChart && (withChart || chart) ? readChartScreen() : null;
    const sending = pics;
    setDraft("");
    setPics([]);
    stick.current = true;
    setLive({ question, text: "", thinking: "", tools: [], charts: [], error: null });
    const ctl = new AbortController();
    stop.current = ctl;
    let made: number | null = null;
    let answer = "";
    const used: string[] = [];
    const drawn: ChatChart[] = [];
    const toDraw: unknown[] = [];
    const setups: ChatSetup[] = [];
    const proposals: Proposal[] = [];
    const toPropose: unknown[] = [];
    const desk: { id: string; act: DeskAct }[] = [];
    /** By the call's own id: several in one round do not end in the order they began. */
    const toDesk = new Map<string, unknown>();
    let failed: string | null = null;
    let finished: ChatBubble | null = null;
    // The answer arrives in more pieces than the screen draws frames: what is shown grows once per frame.
    // Only the showing waits; `answer` above takes every piece as it comes, and is what is kept at the end.
    // Drawn inside the frame that asked for it, not in a task after it: else every frame would show the one before.
    const shown = frameBatch<(l: Live) => Live>((steps) => flushSync(() => setLive((l) => (l ? steps.reduce((x, step) => step(x), l) : l))));
    try {
      await streamChat({ threadId, model: chosen, effort, message: question, screen: seen ? { text: seen.text.slice(0, 20_000), image: seen.image } : null, images: sending.map(({ media, data }) => ({ media, data })) }, (e) => {
        if (e.t === "thread") made = e.id;
        else if (e.t === "text") {
          answer += e.d;
          shown.add((l) => ({ ...l, text: l.text + e.d }));
        } else if (e.t === "thinking") shown.add((l) => ({ ...l, thinking: (l.thinking + e.d).slice(-400) }));
        else if (e.t === "tool") {
          used.push(e.name);
          // The chat's own version of a setup it rated: drawn next to the trader's on the Terminal chart.
          if (e.name === "suggest_setup") {
            const made = saveAiSetup(e.input);
            if (made) setups.push({ coin: made.coin, side: made.side, ai: { entry: made.entry, stop: made.stop, target: made.targets[0] ?? null }, mine: made.mine });
            // Asked to set it up: the Terminal's ticket opens filled (and the risks he named), armed for his one confirm click.
            const fill = (e.input as any)?.fill;
            if (made && fill) {
              const v = fill.version === "mine" && made.mine ? made.mine : { entry: made.entry, stop: made.stop, target: made.targets[0] ?? null };
              const risk = { hl: typeof fill.hyperliquid === "number" ? fill.hyperliquid : undefined, ownit: typeof fill.ownit === "number" ? fill.ownit : undefined };
              if (setUpTrade({ coin: made.coin, side: made.side, ...v, from: "chat", risk, arm: true }) && !/^#\/(terminal|continuations)/.test(window.location.hash)) navigate("/terminal");
            }
          }
          // Lines, boxes and notes it was asked to draw: added to the trader's drawings once the server took them.
          if (e.name === "draw_on_chart") toDraw.push(e.input);
          if (e.name === "propose_orders") toPropose.push(e.input);
          if (e.name === "propr_act" && e.id) toDesk.set(e.id, e.input);
          const chart = chartOf(e.name, e.input);
          if (chart) drawn.push(chart);
          setLive((l) => (l ? { ...l, tools: [...l.tools, { name: e.name, done: false, ok: true }], charts: chart ? [...l.charts, chart] : l.charts } : l));
        } else if (e.t === "tool_done") {
          // Alerts the chat set or removed: their dotted lines on the chart follow at once.
          // A call the chat corrected: the Call Sheet reads it again.
          if (e.name === "edit_coach_trade" || e.name === "coach_sizes") void queryClient.invalidateQueries({ queryKey: ["/api/call-sheet"] });
          if (e.name === "set_alerts" || e.name === "remove_alerts") void queryClient.invalidateQueries({ queryKey: ["/api/terminal/alerts"] });
          if (e.name === "draw_on_chart") {
            const input = toDraw.shift();
            if (e.ok && input) addChatDrawings(input);
          }
          // Shown only when the server found the plan whole; the model's input as it was checked.
          if (e.name === "propose_orders") {
            const input = toPropose.shift() as any;
            const made: Proposal | null = input?.coin ? { coin: String(input.coin), orders: input.orders ?? [], rules: input.rules ?? [], ...(input.peg ? { peg: input.peg } : {}) } : null;
            if (e.ok && made && !checkProposal(made).length) proposals.push(made);
          }
          // Shown when the server took it as something it can do; the card asks again what it would do as it opens.
          if (e.name === "propr_act") {
            const act = deskAct.safeParse(e.id && toDesk.get(e.id));
            if (e.ok && e.id && act.success) desk.push({ id: e.id, act: act.data });
          }
          setLive((l) => {
            if (!l) return l;
            // The first of that name still running: calls of one round finish in the order they were made.
            const i = l.tools.findIndex((t) => t.name === e.name && !t.done);
            return i < 0 ? l : { ...l, tools: l.tools.map((t, j) => (j === i ? { ...t, done: true, ok: e.ok } : t)) };
          });
        }
        else if (e.t === "error") failed = e.message;
        else if (e.t === "done") finished = { role: "assistant", text: answer.trim() + (e.note ? `\n\n_${e.note}_` : ""), tools: used, charts: drawn, setups, proposals, desk, at: new Date().toISOString(), model: e.model, usage: e.usage };
      }, ctl.signal);
    } catch (err: any) {
      if (!ctl.signal.aborted) failed = String(err?.message ?? err);
    }
    stop.current = null;
    // What follows sets the whole answer (or clears it): pieces still waiting for a frame must not land on top.
    shown.cancel();
    if (finished) {
      const id = made ?? threadId;
      if (id != null) {
        // Put where the conversation is read from, so the answer is on the page without a round trip.
        queryClient.setQueryData<ChatThread>(["/api/chat/threads", String(id)], (old) => ({
          id,
          title: old?.title ?? question.slice(0, 60),
          model: chosen,
          messages: [...(old?.messages ?? []), { role: "user", text: question, tools: [], at: new Date().toISOString() }, finished!],
        }));
        setThreadId(id);
      }
      setLive(null);
      void queryClient.invalidateQueries({ queryKey: ["/api/chat"], exact: true });
      return;
    }
    // Stopped or failed: nothing was stored, so the question goes back in the box.
    setDraft(question);
    setPics(sending);
    setLive(failed ? { question, text: answer, thinking: "", tools: [], charts: [], error: failed } : null);
  };

  const fresh = () => {
    stop.current?.abort();
    setThreadId(null);
    setLive(null);
  };

  const select = "h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring";
  const empty = bubbles.length === 0 && !live;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="chat-panel">
      {/* The header folds the chat on a click anywhere but its own controls. */}
      <div
        data-drag-handle
        className="flex cursor-pointer select-none items-center justify-between gap-1 border-b border-border/60 px-2 py-1.5 transition-colors hover:bg-secondary/40"
        onClick={(e) => {
          if ((e.target as Element).closest("button, select, input, a, [role=button]")) return;
          onFold();
        }}
        title="Click to fold · drag to move, drop on the bottom edge to dock"
        data-testid="chat-head"
      >
        <span className="flex items-center gap-2 pl-1 text-sm font-semibold" title="Reads your screener, positions, journal and charts, and can search the web. It cannot place or change a trade. Billed to the server's Anthropic key per message.">
          Chat
          {answering && <ThinkingDots />}
        </span>
        <div className="flex min-w-0 items-center gap-0.5">
          <select className={`${select} min-w-0 max-w-[9.5rem]`} value={threadId ?? ""} onChange={(e) => (e.target.value ? (stop.current?.abort(), setLive(null), setThreadId(Number(e.target.value))) : fresh())} aria-label="Conversation" data-testid="chat-thread">
            <option value="">New conversation</option>
            {(home.data?.threads ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          {home.data && <NotesButton notes={home.data.notes ?? ""} />}
          <Button size="sm" variant="ghost" className="h-8 px-2" onClick={fresh} title="Start a new conversation" data-testid="chat-new">
            <MessageSquarePlus className="h-4 w-4" />
          </Button>
          {threadId != null && (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-muted-foreground hover:text-loss"
              disabled={del.isPending || answering}
              onClick={() => {
                if (!window.confirm("Delete this conversation?")) return;
                del.mutate(threadId, { onSuccess: fresh });
              }}
              title="Delete this conversation"
              data-testid="chat-delete"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
          {headExtra}
          <Button size="sm" variant="ghost" className="h-8 px-2" onClick={onFold} title="Fold the chat away" aria-label="Fold the chat away" data-testid="chat-fold">
            <ChevronDown className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {home.data && !home.data.enabled && (
        <p className="border-b border-amber-500/40 px-3 py-2 text-xs text-amber-500" data-testid="chat-disabled">
          The chat needs ANTHROPIC_API_KEY set on the server (the same key the screener's AI summary uses).
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = followsEnd(stick.current, lastTop.current, el);
            lastTop.current = el.scrollTop;
          }}
          data-testid="chat-messages"
        >
          <div ref={list} className="space-y-4 p-3">
            {empty && (
              <div className="space-y-2 py-6">
                <p className="text-sm text-muted-foreground">Ask about the screener, your positions or your trading. For example:</p>
                <div className="flex flex-col gap-1.5">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" disabled={!home.data?.enabled} onClick={() => void send(s)} className="rounded-md border border-border px-3 py-2 text-left text-xs text-foreground/90 transition-colors hover:border-primary/40 disabled:opacity-50" data-testid="chat-starter">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {threadId != null && thread.isLoading && <p className="text-xs text-muted-foreground">Loading the conversation…</p>}
            {bubbles.map((b, i) => (
              <Bubble key={i} b={b} modelLabel={modelLabel} old={i < bubbles.length - ALWAYS_DRAWN} />
            ))}
            {live && (
              <>
                <Bubble b={{ role: "user", text: live.question, tools: [], at: "" }} modelLabel={modelLabel} />
                <div className="space-y-1.5" data-testid="chat-live">
                  {live.tools.length > 0 && <ToolChips tools={live.tools} />}
                  {live.charts.map((c, i) => (
                    <ChartCard key={i} c={c} />
                  ))}
                  {live.text && (
                    <div className="animate-in fade-in duration-300">
                      <Markdown text={live.text} />
                      {!live.error && <ThinkingDots className="mt-1 opacity-70" />}
                    </div>
                  )}
                  {!live.error && !live.text && (
                    <div className="flex items-start gap-2 rounded-lg bg-secondary/40 px-3 py-2 text-xs animate-in fade-in slide-in-from-bottom-1 duration-300" data-testid="chat-thinking">
                      <ThinkingDots className="mt-1 shrink-0" />
                      <span className="line-clamp-2 bg-[linear-gradient(90deg,hsl(var(--muted-foreground))_0%,hsl(var(--muted-foreground))_40%,hsl(var(--foreground))_50%,hsl(var(--muted-foreground))_60%,hsl(var(--muted-foreground))_100%)] bg-[length:200%_100%] bg-clip-text text-transparent animate-chat-shimmer motion-reduce:animate-none">
                        {live.thinking ? live.thinking.split("\n").filter(Boolean).pop() : live.tools.length ? "Reading the data…" : "Thinking…"}
                      </span>
                    </div>
                  )}
                  {live.error && (
                    <p className="text-xs text-amber-500" data-testid="chat-error">
                      {live.error} Your message is back in the box.
                    </p>
                  )}
                </div>
              </>
            )}
            <div ref={end} />
          </div>
        </div>

        <form
          className="border-t border-border/60 p-2"
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (takePictures(e.dataTransfer.files)) e.preventDefault();
          }}
          onPaste={(e) => {
            if (takePictures(Array.from(e.clipboardData.items).map((i) => i.getAsFile()).filter((f): f is File => f != null))) e.preventDefault();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          {pics.length > 0 && (
            <div className="mb-2 flex gap-1.5" data-testid="chat-pictures">
              {pics.map((p, i) => (
                <div key={i} className="relative">
                  <img src={p.url} alt="" className="h-14 w-20 rounded border border-border object-cover" />
                  <button type="button" onClick={() => setPics((all) => all.filter((_, j) => j !== i))} className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground" aria-label="Remove picture">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter is a new line. Not while an input method is composing a character.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(draft);
              }
            }}
            rows={2}
            placeholder={home.data?.enabled === false ? "No Anthropic key on the server" : "Ask about the screener, a coin, your positions, your trading…"}
            disabled={home.data?.enabled === false}
            className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            aria-label="Message"
            data-testid="chat-input"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => picker.current?.click()} className="text-muted-foreground hover:text-foreground" title="Add a picture (or paste one into the box)" aria-label="Add a picture" data-testid="chat-add-picture">
                <ImagePlus className="h-4 w-4" />
              </button>
              <input
                ref={picker}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) takePictures(e.target.files);
                  e.target.value = "";
                }}
              />
              {hasChart && (
                <>
                  <label className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground" title="Send what the chart shows with each question: the market, the read, the levels, what you drew, the order ticket and a picture" data-testid="chat-with-chart">
                    <input
                      type="checkbox"
                      checked={withChart}
                      onChange={(e) => {
                        setWithChart(e.target.checked);
                        keep(CHART_KEY, e.target.checked ? "1" : "0");
                      }}
                    />
                    chart
                  </label>
                  <button type="button" disabled={answering || home.data?.enabled === false} onClick={() => void send("Rate the setup on my Terminal chart right now: the position or order I have on it, against the levels and timeframes it shows.", true)} className="text-xs font-medium text-primary hover:underline disabled:opacity-50" data-testid="chat-rate-setup">
                    Rate this setup
                  </button>
                </>
              )}
              <select
                className={select}
                value={chosen}
                onChange={(e) => {
                  setModel(e.target.value);
                  keep(MODEL_KEY, e.target.value);
                }}
                aria-label="Model"
                title={models.find((m) => m.id === chosen)?.note}
                data-testid="chat-model"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id} title={m.note}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select
                className={select}
                value={effort}
                onChange={(e) => {
                  setEffort(e.target.value as ChatEffort);
                  keep(EFFORT_KEY, e.target.value);
                }}
                aria-label="How hard it thinks"
                title="How hard the model thinks before answering: quicker and cheaper, or slower and more careful"
                data-testid="chat-effort"
              >
                {(home.data?.efforts ?? (["low", "medium", "high"] as ChatEffort[])).map((x) => (
                  <option key={x} value={x}>
                    {EFFORT_LABEL[x]}
                  </option>
                ))}
              </select>
            </div>
            {/* Stop and Send are one button to the browser, and a click can turn one into the other before it is over: Stop
                must not go on to submit, the second click of a double click is not one on the button now there, and a key held
                down presses once. */}
            {answering ? (
              <Button type="button" size="sm" variant="outline" className="h-8" onClick={(e) => { e.preventDefault(); if (e.detail !== 2) stop.current?.abort(); }} onKeyDown={once} data-testid="chat-stop">
                <Square className="mr-1 h-3 w-3" /> Stop
              </Button>
            ) : (
              <Button type="submit" size="sm" className="h-8" onClick={(e) => { if (e.detail > 1) e.preventDefault(); }} onKeyDown={once} disabled={!draft.trim() || !chosen || home.data?.enabled === false} data-testid="chat-send">
                <ArrowUp className="mr-1 h-3.5 w-3.5" /> Send
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

/** A key held down repeats: only its first press counts. */
const once = (e: { repeat: boolean; preventDefault(): void }) => {
  if (e.repeat) e.preventDefault();
};

type Pic = { media: "image/jpeg"; data: string; url: string };

/** A picture as a JPEG at most 1800 pixels on its long side: enough to read a chart's labels, small enough to send. */
async function pictureOf(f: File): Promise<Pic | null> {
  try {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d");
    if (!g) return null;
    g.fillStyle = "#131722";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const url = c.toDataURL("image/jpeg", 0.88);
    const data = url.split(",")[1];
    return data && data.length < 2_800_000 ? { media: "image/jpeg", data, url } : null;
  } catch {
    return null;
  }
}
