import { isHidden } from "@shared/call-sheet-view";
import { videoStatus } from "@shared/call-sheet-stats";
import { useCallLinksClock } from "@/components/call-sheet/call-links";
import { readingLate } from "@/lib/coach-reading";
import { IntakeHealth } from "@/components/call-sheet/intake-health";
import { useLayout } from "@/lib/layout";
import { CallAlertsSwitch } from "@/components/call-alerts";
import { useEffect, useRef, useState } from "react";
import { useLocation, useRoute } from "wouter";
import { API_BASE, apiRequest } from "@/lib/queryClient";
import { invalidateCallSheet, useCallSheet, type CallSheetData } from "@/lib/call-sheet";
import DeskSection from "@/components/call-sheet/desk";
import SymbolsSection from "@/components/call-sheet/symbols";
import CoachesSection from "@/components/call-sheet/coaches";
import VideosSection from "@/components/call-sheet/videos";
import { VideoReviews } from "@/components/call-sheet/video-timeline";
import TradersSection from "@/components/call-sheet/traders";
import AccountsSection from "@/components/call-sheet/accounts";
import PilotSection from "@/components/call-sheet/pilot";
import ProprSection from "@/components/call-sheet/propr";
import HlCoachSection from "@/components/call-sheet/hl-coach";
import { silentChannels, type ChannelMap, type IntakeMeta } from "@shared/call-sheet-intake";
import { CoachPicker, EventsStrip, JumpBar, WalkBar, useCallPage } from "@/components/call-sheet/chrome";
import { fmtDay } from "@/components/call-sheet/bits";
import { AddPost } from "@/components/call-sheet/add-post";
import { ChevronDown, Search } from "lucide-react";

const TABS = [
  { id: "pilot", label: "Pilot" },
  { id: "desk", label: "Desk" },
  { id: "symbols", label: "Symbols" },
  { id: "coaches", label: "Coaches" },
  { id: "videos", label: "Videos" },
  { id: "traders", label: "Traders" },
  { id: "propr", label: "Propr" },
  { id: "hyperliquid", label: "Hyperliquid" },
  { id: "accounts", label: "Accounts" },
] as const;
type TabId = (typeof TABS)[number]["id"];
/** The trades themselves, on paper and for real: pages of their own in V5. */
const tracked = (t: TabId): t is "pilot" | "propr" | "hyperliquid" | "accounts" => t === "pilot" || t === "propr" || t === "hyperliquid" || t === "accounts";

const RESEARCH_TABS = TABS.filter(t => !tracked(t.id));

const ago = (iso: string | number | null | undefined): string => {
  if (!iso) return "never";
  const ms = Date.now() - (typeof iso === "number" ? iso * (iso < 1e12 ? 1000 : 1) : Date.parse(iso));
  if (!Number.isFinite(ms)) return "never";
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** Bring the history over: the file the old page's documents were saved to. */
function ImportHistory({ again = false }: { again?: boolean }) {
  const input = useRef<HTMLInputElement | null>(null);
  const [state, setState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const take = async (file: File) => {
    setState({ busy: true, message: null });
    try {
      const parsed = JSON.parse(await file.text());
      const res = await apiRequest("POST", "/api/call-sheet/import", { collections: parsed.collections ?? parsed });
      const n = (await res.json()).imported as Record<string, number>;
      setState({ busy: false, message: `Brought over ${n.calls ?? 0} calls, ${n.trades ?? 0} trades and ${n.videos ?? 0} videos.` });
      // Price queries and document queries invalidate separately.
      invalidateCallSheet();
      invalidateCallSheet(false);
    } catch (err: any) {
      setState({ busy: false, message: String(err?.message ?? "That file could not be read.").slice(0, 200) });
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <input ref={input} type="file" accept="application/json,.json" className="hidden" onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (file) void take(file);
      }} data-testid="input-call-import" />
      <button type="button" disabled={state.busy} onClick={() => input.current?.click()} className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-secondary disabled:opacity-50" data-testid="button-call-import">
        {state.busy ? "Bringing it over…" : again ? "Import a newer export" : "Import history file"}
      </button>
      {state.message && <span role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{state.message}</span>}
    </span>
  );
}

/**
 * Start the copy from the old page now. The coach scans write to the old page and a task copies what is new into
 * Edgeline every hour; this starts that task early. It answers as soon as the run has started; the page refreshes
 * by itself when the copy writes, a couple of minutes later.
 */
function RefreshNow({ copy }: { copy: NonNullable<CallSheetData["copy"]> }) {
  const [state, setState] = useState<{ busy: boolean; message: string | null; error: boolean }>({ busy: false, message: null, error: false });
  const press = async () => {
    setState({ busy: true, message: null, error: false });
    try {
      await apiRequest("POST", "/api/call-sheet/refresh");
      setState({ busy: false, message: "Started: new data in about 2 min.", error: false });
      // The copy's writes refresh the page on their own; this catches the case where nothing was new.
      setTimeout(() => invalidateCallSheet(false), 4 * 60_000);
    } catch (err: any) {
      const raw = String(err?.message ?? "").replace(/^\d{3}:\s*/, "");
      let message = raw || "The copy did not start.";
      try {
        message = JSON.parse(raw).message ?? message;
      } catch {
        /* plain text */
      }
      setState({ busy: false, message: message.slice(0, 200), error: true });
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground" data-testid="call-refresh">
      {/* The old page's copy only matters while it is still being made: weeks old, it says nothing about today. */}
      {(hoursSince(copy.lastRunAt) ?? 0) < 48 && <span title={copy.lastCopyAt ? `Last copy that brought something new: ${ago(copy.lastCopyAt)} (${copy.lastCopied ?? 0} documents)` : "Copied from the old page every hour"}>
        copied {ago(copy.lastRunAt)}
      </span>}
      {copy.configured ? (
        <button type="button" disabled={state.busy} onClick={() => void press()} className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary disabled:opacity-50" data-testid="button-call-refresh">
          {state.busy ? "Starting…" : "Refresh now"}
        </button>
      ) : (
        <span title="Set CALL_SHEET_COPY_URL and CALL_SHEET_COPY_TOKEN on the server to turn this on.">refresh not set up</span>
      )}
      {state.message && <span className={state.error ? "text-loss" : ""} data-testid="text-call-refresh">{state.message}</span>}
      <CallAlertsSwitch />
    </span>
  );
}

/**
 * The whole "Levels" TradingView indicator, built by the server from the sheet as it is now, onto the clipboard:
 * for pasting into TradingView's Pine editor when the connector's daily calls are spent.
 */
function CopyIndicator() {
  const [state, setState] = useState<{ busy: boolean; message: string | null; error: boolean; title?: string }>({ busy: false, message: null, error: false });
  const press = async () => {
    setState({ busy: true, message: null, error: false });
    const job = fetch(`${API_BASE}/api/call-sheet/pine`, { credentials: "include" }).then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.message ?? `The indicator could not be built (${r.status}).`);
      return body as { code: string; bytes: number; levels: number | null; trades: number | null; callsUpTo?: string | null; build: string; notes: string[]; generatedAt: string };
    });
    try {
      // Handed to the clipboard while it is still being built, so the click still counts as the reader's own.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": job.then((j) => new Blob([j.code], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText((await job).code);
      }
      const j = await job;
      const kb = `${Math.round(j.bytes / 1024)} KB`;
      setState({
        busy: false,
        error: j.notes.length > 0,
        message: `Copied · ${kb} · ${j.levels ?? "?"} levels · ${j.trades ?? "?"} trades${j.callsUpTo ? ` · calls to ${fmtDay(j.callsUpTo)}` : ""}${j.notes.length ? ` · ${j.notes.join("; ")}` : ""}`,
        title: `Built ${new Date(j.generatedAt).toLocaleTimeString()} (${j.build}). Paste it into TradingView's Pine editor over the Levels script and save.`,
      });
    } catch (err: any) {
      const reason = await job.then(() => null, (e: Error) => e.message);
      setState({ busy: false, error: true, message: (reason ?? String(err?.message ?? "Could not copy.")).slice(0, 240) });
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[11px]">
      <button type="button" disabled={state.busy} onClick={() => void press()} className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary disabled:opacity-50" title="The whole Levels indicator, built from the Call Sheet now, to paste into TradingView's Pine editor" data-testid="button-copy-indicator">
        {state.busy ? "Building…" : "Copy indicator"}
      </button>
      {state.message && (
        <span className={state.error ? "text-amber-500" : "text-muted-foreground"} title={state.title} data-testid="text-copy-indicator">
          {state.message}
        </span>
      )}
    </span>
  );
}

/** Where the keyboard is being typed into something: no shortcut may fire. */
const typing = (e: KeyboardEvent): boolean => {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || Boolean(el.closest?.('[role="dialog"],[role="menu"],[role="listbox"],[cmdk-root]'));
};
/** Hours since a time given as ISO text, seconds or milliseconds. */
const hoursSince = (v: string | number | null | undefined): number | null => {
  if (!v) return null;
  const ms = typeof v === "number" ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v);
  return Number.isFinite(ms) ? (Date.now() - ms) / 3_600_000 : null;
};

export default function CallSheetPage() {
  const [, params] = useRoute("/calls/:tab?/:arg?");
  const [, navigate] = useLocation();
  const focus = useLayout().version === "v5";
  const sheet = useCallSheet();
  useCallLinksClock();
  const page = useCallPage(sheet);
  const urlTab: TabId = TABS.some((t) => t.id === params?.tab) ? (params?.tab as TabId) : "pilot";
  const urlArg = params?.arg ? decodeURIComponent(params.arg) : null;
  // A trade opens over the page it was clicked on, so that page stays underneath it.
  const tradeUrl = urlTab === "traders" && !!urlArg?.startsWith("trade:");
  const matched = tradeUrl && sheet.ctx.trades.some((t) => t.id === urlArg?.slice(6));
  const tradeOpen = !focus && matched;
  const tradePage = focus && matched;
  const under = useRef<{ tab: TabId; arg: string | null }>({ tab: "desk", arg: null });
  // A trade that is no longer on the sheet falls through to the traders page, which says so.
  if (focus || !tradeUrl || (!tradeOpen && !sheet.loading)) under.current = { tab: urlTab, arg: urlArg };
  const { tab, arg } = under.current;
  const tracking = focus && tracked(tab);
  const tabs = useRef<HTMLDivElement>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  useEffect(() => setToolsOpen(false), [tab, arg]);
  const go = (t: TabId, a?: string | null) => navigate(`/calls/${t}${a ? `/${encodeURIComponent(a)}` : ""}`);
  const feed = sheet.data?.meta.feed as { lastRunAt?: string | number; lastChangeAt?: string | number } | undefined;
  const prices = sheet.prices;
  const newVideos = (sheet.data?.videos ?? []).filter(v => !isHidden(sheet.ctx, v.source ?? "") && videoStatus(v) === "new").length;
  const visibleTabs = focus ? RESEARCH_TABS : TABS;
  /* A number opens its section, / goes to the search. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
      if (tabs.current?.contains(e.target as Node) && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
        const index = visibleTabs.findIndex(t => t.id === tab);
        const count = visibleTabs.length;
        const next = e.key === "Home" ? 0 : e.key === "End" ? count - 1 : (index + (e.key === "ArrowRight" ? 1 : -1) + count) % count;
        e.preventDefault();
        tabs.current.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        navigate(`/calls/${visibleTabs[next].id}`);
        return;
      }
      const n = Number(e.key);
      if (n >= 1 && n <= TABS.length) {
        e.preventDefault();
        navigate(`/calls/${TABS[n - 1].id}`);
      } else if (e.key === "/") {
        const input = document.getElementById("calls-search");
        if (input) {
          e.preventDefault();
          if (tradePage && !toolsOpen) {
            setToolsOpen(true);
            requestAnimationFrame(() => input.focus());
          } else input.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, tab, visibleTabs, tradePage, toolsOpen]);
  // The hourly reading should never be more than a couple of hours old: past that, say so plainly.
  // Intake timestamps also advance on idle polls and reader heartbeats.
  const intake = sheet.data?.meta.intake as IntakeMeta | undefined;
  const discord = Object.values(intake?.channels ?? {})
    .filter(c => c.source === "discord-bot" || c.source === "userscript")
    .map(c => Date.parse(c.lastAt)).filter(Number.isFinite);
  const lastPost = discord.length ? Math.max(...discord) : null;
  const scanAge = hoursSince(feed?.lastRunAt);
  // A followed channel with nothing for two hours on a weekday: the intake has likely stopped, not the coach.
  const quiet = intake ? silentChannels(intake, ((sheet.data?.meta.channels as { channels?: ChannelMap } | undefined)?.channels ?? {}), Date.now()) : [];
  const stale = readingLate(sheet.data?.meta, Date.now());
  const Section = { desk: DeskSection, symbols: SymbolsSection, coaches: CoachesSection, videos: VideosSection, traders: TradersSection, pilot: PilotSection, propr: ProprSection, hyperliquid: HlCoachSection, accounts: AccountsSection }[tab];
  const sheetActions = <>
    <AddPost sources={sheet.ctx.sources} />
    {!tracking && <CopyIndicator />}
  </>;
  const health = !tracking && <IntakeHealth beat={Object.values(intake?.tabs ?? {}).map(t => t.seenAt).sort().at(-1)} />;

  return (
    <div className={`mx-auto w-full max-w-[1500px] ${tradePage ? "space-y-2" : "space-y-4"}`} data-testid="page-call-sheet">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="mr-auto">{tracking ? TABS.find((t) => t.id === tab)!.label : "Call sheet"}</h1>
        {/* When each half last ran, so a quiet page is told apart from a stopped one. */}
        <p className="text-xs text-muted-foreground max-sm:order-last max-sm:w-full" data-testid="text-call-status">
          {lastPost && <span title="Most recent Discord message received, including posts awaiting interpretation">Discord post {ago(lastPost)} · </span>}
          {(scanAge != null || !lastPost) && <span className={stale ? "font-medium text-amber-500" : ""} title="Last scheduled coach scan">
            Coach scan {ago(feed?.lastRunAt)} ·{" "}
          </span>}
          {intake?.readerDownAt && <span className="font-medium text-amber-500">Reader offline · </span>}
          Prices {prices ? `${ago(prices.at)}${prices.failed.length ? ` (no feed: ${prices.failed.join(", ")})` : ""}` : prices === null ? "not read yet" : "…"}
        </p>
        {sheet.data?.copy && (tracking ? <CallAlertsSwitch /> : <RefreshNow copy={sheet.data.copy} />)}
        {tradePage ? (
          <button type="button" ref={toolsButton} aria-expanded={toolsOpen} aria-controls="trade-sheet-tools"
            className="flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
            onClick={() => setToolsOpen(!toolsOpen)}>
            <Search size={14} /> Search &amp; tools <ChevronDown size={14} className={toolsOpen ? "rotate-180" : ""} />
          </button>
        ) : sheetActions}
        {intake?.counts && (intake.counts.new || intake.counts.failed || intake.counts.unassigned) ? (
          <p className="w-full text-[11px] text-muted-foreground sm:w-auto" data-testid="text-call-intake" title="Posts the intake holds: waiting to be read, failed after its tries, or from a channel with no coach mapped">
            intake: new {intake.counts.new ?? 0} · <span className={intake.counts.failed ? "text-loss" : ""}>failed {intake.counts.failed ?? 0}</span> · unassigned {intake.counts.unassigned ?? 0}
          </p>
        ) : null}
        {quiet.length > 0 && (
          <p className="w-full text-[11px] text-amber-500 sm:w-auto" data-testid="text-call-quiet" title="No post from these channels for over two hours on a weekday: check the Discord bot and the intake.">
            quiet 2h+: {quiet.slice(0, 4).map((q) => `${q.name} ${q.hoursQuiet.toFixed(1)}h`).join(" · ")}
            {quiet.length > 4 ? ` · +${quiet.length - 4}` : ""}
          </p>
        )}
        {!tradePage && health}
      </header>
      {/* Keep the search mounted for the / shortcut. A trade has its own date and symbol. */}
      {tradePage && (
        <div id="trade-sheet-tools" hidden={!toolsOpen} className="space-y-2 border-y border-border py-2"
          onKeyDown={e => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || (e.target as HTMLElement).closest('[role="dialog"]')) return;
            e.preventDefault();
            setToolsOpen(false);
            toolsButton.current?.focus();
          }}>
          <JumpBar sheet={sheet} page={page} go={go} tab="traders" arg={arg} />
          <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:min-h-9">{sheetActions}</div>
          {/* Unmount on collapse so IntakeHealth stops any replay after its current post. */}
          {toolsOpen && health}
        </div>
      )}
      {!tracking && <div ref={tabs} className="section-tabs relative" role="tablist" aria-label="Call sheet sections">
        {visibleTabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} onClick={() => go(t.id)} className="whitespace-nowrap" data-testid={`tab-calls-${t.id}`}>
            {t.label}
            {!focus && <kbd className="ml-2 hidden font-mono text-[11px] font-normal text-muted-foreground xl:inline">{TABS.indexOf(t) + 1}</kbd>}
            {t.id === "videos" && newVideos > 0 && <span className="ml-1.5 font-mono text-xs text-primary">{newVideos}</span>}
          </button>
        ))}
      </div>}
      {sheet.loading ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Loading calls…</p>
      ) : sheet.error ? (
        <div role="alert" className="space-y-3 py-16 text-center text-sm">
          <p className="text-loss [overflow-wrap:anywhere]">{sheet.error}</p>
          <button type="button" className="rounded-md border border-border px-3 py-2 hover:bg-secondary" onClick={() => invalidateCallSheet(false)}>Retry</button>
        </div>
      ) : sheet.empty ? (
        <>
          {/* Video reviews are stored independently of the coach feed. */}
          {tab === "videos" && <VideoReviews />}
          <div className="space-y-3 rounded-xl border border-dashed border-border px-4 py-12 text-center">
            <h2 className="text-base font-medium">No coach updates yet</h2>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">Import a previous Call Sheet export to see saved calls, trades and videos.</p>
            <ImportHistory />
            {!sheet.data?.tokenSet && <p className="mx-auto max-w-md text-xs text-muted-foreground">Set CALL_SHEET_TOKEN on the server to enable hourly updates.</p>}
          </div>
        </>
      ) : (
        <>
          {!tradePage && !tracked(tab) && tab !== "videos" && <JumpBar sheet={sheet} page={page} go={go} tab={tab} arg={arg} />}
          {/* As on the old page: the day's events on the desk and the symbols; what is new, prices near a level and the running trades on the desk alone. */}
          {(tab === "desk" || tab === "symbols") && <EventsStrip sheet={sheet} page={page} />}
          {/* Who counts and who gives the day's levels: set where the coaches are. */}
          {tab === "coaches" && !arg && <CoachPicker sheet={sheet} />}
          <Section sheet={sheet} arg={arg} go={go} page={page} day={page.day} />
          {tradeOpen && <TradersSection sheet={sheet} arg={urlArg} go={go} />}
          {!tracked(tab) && <WalkBar sheet={sheet} page={page} go={go} />}
          {/* Until every task writes here, a newer export of the old page can be laid over what is here. */}
          {tab === "coaches" && !arg && (
            <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <ImportHistory again /> Documents are matched by id: nothing is duplicated, and your choices made here are kept.
            </p>
          )}
        </>
      )}
    </div>
  );
}
