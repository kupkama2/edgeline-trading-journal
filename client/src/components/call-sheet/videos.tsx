import { VideoReviews, WatchSource } from "./video-timeline";
import { readCall } from "@shared/call-sheet-read";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { saveCallDoc, type CallSheet } from "@/lib/call-sheet";
import { apiRequest } from "@/lib/queryClient";
import { pcRunPatch, sortedVideos, videoCall, videoRead, videoStatus, type VideoDoc, type VideoRead } from "@shared/call-sheet-stats";
import { coachIds, coachName, type CallCtx, type CallDoc } from "@shared/call-sheet-view";
import { WATCH_TIERS, type VideoRule, type WatchTier } from "@shared/call-sheet-intake";
import { BiasBadge, CoachTag, fmtCallTime, miniButton, safeLink } from "./record-bits";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a symbol, a coach, a trade. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
}

const Ext = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline">
    {children}
    <ArrowUpRight className="h-3 w-3" />
  </a>
);
const Label = ({ children }: { children: React.ReactNode }) => <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</span>;

const TIER_TEXT: Record<string, string> = { watch: "font-medium text-primary", log: "text-foreground", skim: "", skip: "text-muted-foreground line-through" };
const field = "h-7 rounded-md border border-border bg-background px-2 text-xs";

/**
 * meta/videoRules: which videos to watch, log, skim or skip, by presenter and
 * words in the title. The first rule that fits decides; a video no rule fits
 * goes by the coach's tier. Applied as each new video comes in.
 */
function VideoRules({ ctx, rules }: { ctx: CallCtx; rules: VideoRule[] }) {
  const coaches = coachIds(ctx);
  const [coach, setCoach] = useState(coaches[0] ?? "");
  const [match, setMatch] = useState("");
  const [tier, setTier] = useState<WatchTier>("watch");
  const [error, setError] = useState(false);
  const save = (next: VideoRule[]) => {
    setError(false);
    saveCallDoc("meta", "videoRules", { rules: next, updatedAt: new Date().toISOString() }).catch(() => setError(true));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = rules.slice();
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    save(next);
  };
  return (
    <Card className="p-4" data-testid="card-video-rules">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">Video rules</h2>
        <p className="text-xs text-muted-foreground">first match wins · no match {"->"} coach tier (main: skim, muted: skip, rest: log)</p>
      </div>
      {rules.length ? (
        <div className="mb-3">
          {rules.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border py-1.5 text-xs first:border-t-0" data-testid={`row-video-rule-${i}`}>
              <span className="w-5 tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="min-w-[8rem] font-medium">{coachName(ctx, r.coach)}</span>
              <span className="min-w-[10rem] flex-1 text-muted-foreground">{r.titleMatch?.trim() && r.titleMatch.trim() !== "*" ? `title has "${r.titleMatch}"` : "every video"}</span>
              <span className={`w-12 ${TIER_TEXT[r.tier] ?? ""}`}>{r.tier}</span>
              <span className="flex gap-1">
                <button type="button" className={miniButton} onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">
                  <ChevronUp className="h-3 w-3" />
                </button>
                <button type="button" className={miniButton} onClick={() => move(i, 1)} disabled={i === rules.length - 1} aria-label="Move down">
                  <ChevronDown className="h-3 w-3" />
                </button>
                <button type="button" className={miniButton} onClick={() => save(rules.filter((_, n) => n !== i))} data-testid={`button-video-rule-remove-${i}`}>
                  Remove
                </button>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mb-3 text-xs text-muted-foreground">No rules yet. Every video goes by its coach's tier.</p>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!coach) return;
          save([...rules, { coach, ...(match.trim() ? { titleMatch: match.trim() } : {}), tier }]);
          setMatch("");
        }}
      >
        <select className={field} value={coach} onChange={(e) => setCoach(e.target.value)} aria-label="Coach" data-testid="select-video-rule-coach">
          {coaches.map((id) => (
            <option key={id} value={id}>
              {coachName(ctx, id)}
            </option>
          ))}
        </select>
        <input className={`${field} w-44`} value={match} onChange={(e) => setMatch(e.target.value)} placeholder="title has (empty: all)" aria-label="Words in the title" data-testid="input-video-rule-match" />
        <select className={field} value={tier} onChange={(e) => setTier(e.target.value as WatchTier)} aria-label="Tier" data-testid="select-video-rule-tier">
          {WATCH_TIERS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button type="submit" className="h-7 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-secondary" data-testid="button-video-rule-add">
          Add rule
        </button>
        {error && <span className="text-[11px] text-loss">Couldn't save the rules. Try again.</span>}
      </form>
    </Card>
  );
}

/** What was read out of a video: the summary, the signals, and the stored call it became. */
function VideoDetail({ v, call, go }: { v: VideoDoc; call: CallDoc | null; go: SectionProps["go"] }) {
  const [full, setFull] = useState(false);
  const signals = Array.isArray(v.signals) ? v.signals : [];
  const items = call ? (call.items ?? []).filter((i) => (i.bias && i.bias !== "none") || (i.levels ?? []).some((l) => typeof l.price === "number")) : [];
  const tldr = v.tldr || call?.headline || "";
  // The channel's own write-up of the stream, saved on the video by the hourly reading.
  const posted = String(v.tzSummary ?? "").trim();
  const postedLink = safeLink(v.tzSummaryUrl);
  if (!tldr && !signals.length && !items.length && !posted) return <p className="mt-2 text-xs text-muted-foreground">Not read yet, so there is no summary. The hourly check adds one when it reads the transcript.</p>;
  const Sym = ({ k }: { k: string }) => (
    <button type="button" onClick={() => go("symbols", k)} className="shrink-0 text-xs font-semibold text-primary hover:underline" title={`Open ${k} and its chart`}>
      {k}
    </button>
  );
  return (
    <div className="mt-2 space-y-3 border-t border-border pt-3">
      {tldr && (
        <div>
          <Label>TLDR</Label>
          <p className="text-sm leading-relaxed">{tldr}</p>
        </div>
      )}
      {v.verdict && (
        <div>
          <Label>Worth watching?</Label>
          <p className="text-sm leading-relaxed">{v.verdict}</p>
        </div>
      )}
      {signals.length > 0 && (
        <div>
          <Label>Signals</Label>
          {signals.map((s, i) => (
            <div key={i} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-0.5 text-xs">
              {s.instrument && <Sym k={s.instrument} />}
              {s.bias && <BiasBadge bias={s.bias} />}
              <span className="min-w-0 flex-1 leading-relaxed">{s.text ?? ""}</span>
            </div>
          ))}
        </div>
      )}
      {items.length > 0 && (
        <div>
          <Label>{signals.length ? "Stored call" : "What was called"}</Label>
          {items.map((i, n) => {
            // The thing to watch first; the coach's read only when there is no condition to show.
            const r = readCall(i.plan, i.context, i.lead);
            const context = r.watch.length ? r.watch.join(" · ") : r.bias || String(i.context ?? "");
            const priced = (i.levels ?? []).filter((l) => typeof l.price === "number").length;
            return (
              <div key={n} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-0.5 text-xs">
                <Sym k={i.instrument} />
                <BiasBadge bias={i.bias} />
                <span className="min-w-0 flex-1 leading-relaxed">
                  {context.slice(0, 180)}
                  {context.length > 180 ? "…" : ""}
                  {/* The levels themselves are on the symbol's chart, never written out here. */}
                  {priced > 0 && (
                    <button type="button" onClick={() => go("symbols", i.instrument)} className="ml-1 text-[11px] text-primary hover:underline">
                      {priced} {priced === 1 ? "level" : "levels"} on the chart →
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {posted && (
        <div>
          <Label>
            The channel's summary
            {postedLink && (
              <>
                {" · "}
                <Ext href={postedLink}>Discord post</Ext>
              </>
            )}
          </Label>
          <p className="whitespace-pre-line text-xs leading-relaxed text-muted-foreground">{posted.length > 600 && !full ? `${posted.slice(0, 600).replace(/\s+\S*$/, "")}…` : posted}</p>
          {posted.length > 600 && (
            <button type="button" className={`${miniButton} mt-1`} onClick={() => setFull((x) => !x)}>
              {full ? "Show less" : "Read the full summary"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const READ_WORD: Record<VideoRead, string> = { asked: "waiting for the PC", transcribed: "transcribed", frames: "frames only", failed: "PC read failed", none: "not read" };
const READ_TONE: Record<VideoRead, string> = { asked: "text-primary", transcribed: "text-foreground", frames: "text-amber-500", failed: "text-loss", none: "" };

function VideoRow({ v, ctx, call, open, onToggle, go }: { v: VideoDoc; ctx: CallCtx; call: CallDoc | null; open: boolean; onToggle: () => void; go: SectionProps["go"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const st = videoStatus(v);
  const read = videoRead(v);
  // Whether this press started the PC at once; null before a press.
  const [woke, setWoke] = useState<boolean | null>(null);
  const yt = v.kind === "youtube";
  const has = !!(v.tldr || v.tzSummary || (v.signals ?? []).length || call);
  const set = (status: string) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    saveCallDoc("videos", v.id, { status, decidedAt: new Date().toISOString() }, true)
      .catch(() => setError(true))
      .finally(() => setBusy(false));
  };
  const deep = () => {
    if (busy) return;
    setBusy(true);
    setError(false);
    saveCallDoc("videos", v.id, pcRunPatch(new Date().toISOString()), true)
      // Then wake the PC; if that cannot be done, the video waits for its next run.
      .then(() => apiRequest("POST", "/api/call-sheet/pc-run"))
      .then((r) => r.json())
      .then((r: { started?: boolean }) => setWoke(r.started === true))
      .catch(() => setError(true))
      .finally(() => setBusy(false));
  };
  const Btn = ({ s, label, kind }: { s: string; label: string; kind?: "yes" | "no" }) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => set(s)}
      className={`rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-50 ${kind === "yes" ? "border-primary/50 text-primary hover:bg-primary/10" : kind === "no" ? "border-border text-muted-foreground hover:bg-secondary" : "border-border hover:bg-secondary"}`}
      data-testid={`button-video-${s}-${v.id}`}
    >
      {label}
    </button>
  );
  const url = safeLink(v.url);
  const edit = safeLink(v.editUrl);
  const discord = safeLink(v.discordUrl);
  return (
    <div className="border-t border-border py-2.5 first:border-t-0" data-testid={`row-video-${v.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-start gap-1.5 text-left text-sm font-medium hover:text-primary">
            <span className="min-w-0">{v.title || "Untitled video"}</span>
            <span className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-[11px] font-normal text-muted-foreground">
              {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              {has ? (open ? "Hide summary" : "Summary") : ""}
            </span>
          </button>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
            {v.source ? <CoachTag ctx={ctx} id={v.source} className="text-foreground" /> : <span>{v.who ?? ""}</span>}
            <span>{fmtCallTime(v.at)}</span>
            <span className="rounded border border-border px-1 py-px">{yt ? "YouTube" : v.kind === "summary" ? "written summary" : "Discord video"}</span>
            {edit && <Ext href={edit}>Edited version</Ext>}
            {url && <Ext href={url}>{edit ? "Live stream" : yt ? "Watch on YouTube" : "Open in Discord"}</Ext>}
            {yt && discord && <Ext href={discord}>Discord post</Ext>}
            {v.watchTier && (
              <span title={v.matchedRule != null ? `Set by rule ${v.matchedRule + 1} in Video rules` : "Set by the coach's tier"}>
                tier <span className={TIER_TEXT[v.watchTier] ?? ""}>{v.watchTier}</span>
              </span>
            )}
            <span className={READ_TONE[read]} title={read === "failed" ? v.pcRun?.reason : v.deep?.at ? `Read ${fmtCallTime(v.deep.at)}` : undefined} data-testid={`text-video-read-${v.id}`}>
              {read === "asked" && woke ? "PC started" : READ_WORD[read]}
              {read === "transcribed" || read === "frames" ? ` · ${v.deep?.frames ?? 0} frames` : ""}
            </span>
            {v.slot && (
              <span title={v.slot.confirmed ? "Coach set by the stream schedule" : "Coach set by the stream schedule; the host of this slot is not confirmed"}>
                slot {v.slot.show} {v.slot.time}
                {v.slot.confirmed ? "" : " ?"}
              </span>
            )}
            {v.noSlot && (
              <span className="text-amber-500" title="Posted in a shared stream channel at a time no slot in the stream schedule fits: check whose it is">
                no slot
              </span>
            )}
          </div>
          {v.note && <p className="mt-1 text-xs text-muted-foreground">{v.note}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {read !== "asked" && (
            <button type="button" disabled={busy} onClick={deep} className="rounded-md border border-border px-2 py-1 text-xs font-medium hover:bg-secondary disabled:opacity-50" data-testid={`button-video-deep-${v.id}`} title="Your PC transcribes it and reads the frames on its next run, within the hour while the PC is on">
              {read === "none" || read === "failed" ? "Run on PC" : "Run again"}
            </button>
          )}
          {st === "new" ? (
            <>
              <Btn s="queue" label="Want to watch" kind="yes" />
              <Btn s="skip" label="Skip" kind="no" />
            </>
          ) : st === "queue" ? (
            <>
              <Btn s="watched" label="Watched" kind="yes" />
              <Btn s="skip" label="Skip" kind="no" />
            </>
          ) : (
            <Btn s="queue" label="Back to my list" />
          )}
        </div>
      </div>
      {error && <p className="mt-1 text-[11px] text-loss">Couldn't save that choice. Try again.</p>}
      {open && <WatchSource url={v.url}/> }
      {open && <VideoDetail v={v} call={call} go={go} />}
    </div>
  );
}

/** Every video and stream the coaches posted: decide on the new ones, keep a list to watch. */
export default function VideosSection({ sheet, go }: SectionProps) {
  const ctx = sheet.ctx;
  const all = useMemo(() => sortedVideos((sheet.data?.videos ?? []) as VideoDoc[], ctx), [sheet.data?.videos, ctx]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [folds, setFolds] = useState<{ watched: boolean; skip: boolean }>({ watched: false, skip: false });
  const rules = ((sheet.data?.meta.videoRules as { rules?: VideoRule[] } | undefined)?.rules ?? []) as VideoRule[];
  if (!all.length)
    return (
      <div className="space-y-4">
        <VideoReviews/>
        <div className="py-16 text-center">
          <h2 className="text-base font-medium">No coach videos in the queue</h2>
          <p className="mt-1 text-sm text-muted-foreground">Videos and stream links the coaches post show up here after the next check.</p>
        </div>
        <VideoRules ctx={ctx} rules={rules} />
      </div>
    );
  const by = (s: string) => all.filter((v) => videoStatus(v) === s);
  const rows = (list: VideoDoc[]) => list.map((v) => <VideoRow key={v.id} v={v} ctx={ctx} call={videoCall(v, ctx.calls, all)} open={openId === v.id} onToggle={() => setOpenId((x) => (x === v.id ? null : v.id))} go={go} />);
  const section = (id: string, title: string, sub: string, list: VideoDoc[], empty: string) => (
    <Card className="p-4" data-testid={`card-videos-${id}`}>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
      {list.length ? <div>{rows(list)}</div> : <p className="py-2 text-xs text-muted-foreground">{empty}</p>}
    </Card>
  );
  const fold = (id: "watched" | "skip", title: string, list: VideoDoc[]) =>
    list.length ? (
      <Card className="p-4" data-testid={`card-videos-${id}`}>
        <button type="button" aria-expanded={folds[id]} onClick={() => setFolds((f) => ({ ...f, [id]: !f[id] }))} className="flex w-full items-center gap-1.5 text-left text-sm font-semibold">
          {folds[id] ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          {title} <span className="font-normal text-muted-foreground">({list.length})</span>
        </button>
        {folds[id] && <div className="mt-2">{rows(list)}</div>}
      </Card>
    ) : null;
  const queue = by("queue");
  return (
    <div className="space-y-4">
      <VideoReviews/>
      {section("new", "New", "Decide: watch it or skip it.", by("new"), "Nothing new. You're caught up.")}
      {section("queue", "My watch list", `${queue.length} to watch`, queue, "Nothing on your list.")}
      {fold("watched", "Watched", by("watched"))}
      {fold("skip", "Skipped", by("skip"))}
      <VideoRules ctx={ctx} rules={rules} />
    </div>
  );
}
