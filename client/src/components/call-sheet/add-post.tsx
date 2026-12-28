import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { fileToDownscaledDataUrl } from "@/lib/data";
import { invalidateCallSheet } from "@/lib/call-sheet";
import { keptDateFormat } from "@shared/kept-format";
import type { CoachSource } from "@shared/call-sheet-view";
import { handedCoaches, handedCondition, handedR, handedWrong, othersSay, seenOf, withPlan, type HandedBeside, type HandedDraft } from "@shared/handed-post";

const saidOf = (err: any): string => {
  const raw = String(err?.message ?? "").replace(/^\d{3}:\s*/, "");
  try {
    return String(JSON.parse(raw).message ?? raw).slice(0, 200);
  } catch {
    return raw.slice(0, 200) || "That did not work. Try again.";
  }
};
const PRICES = ["entry", "stop", "target"] as const;
const day = keptDateFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const clock = keptDateFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const field = "h-8 w-full rounded-md border border-border bg-background px-2 text-sm tabular-nums";

/** One trade as it was read: every part can be corrected, one press keeps it. */
function Read({ draft, sources }: { draft: HandedDraft; sources: Record<string, CoachSource> }) {
  const { mid, plan: offered, same, others: known, ...read } = draft;
  const [t, setT] = useState(read);
  // What there is of his beside it. Of the trade as it stands here: another coach, market, side or status is asked about anew.
  const [{ plan, others }, setBeside] = useState<Pick<HandedBeside, "plan" | "others">>({ plan: offered, others: known });
  const [into, setInto] = useState(!!offered);
  // As typed, so "0." and an emptied box stay what they are while typing.
  const [px, setPx] = useState(() => {
    const p = withPlan(read, offered);
    return { entry: String(p.entry ?? ""), stop: String(p.stop ?? ""), target: String(p.target ?? "") };
  });
  const [state, setState] = useState<{ busy?: boolean; id?: string; already?: boolean; error?: string }>(same ? { id: same, already: true } : {});
  const num = (s: string) => {
    // A comma is a thousand to some and a decimal to others: not guessed.
    const n = Number(s.trim());
    return s.trim() && Number.isFinite(n) && n > 0 ? n : null;
  };
  const entry = num(px.entry);
  const now = { ...t, entry, stop: num(px.stop), target: num(px.target), zone: entry === read.entry ? read.zone : null, condition: t.status === "planned" ? t.condition : null };
  const unread = PRICES.find((k) => px[k].trim() && now[k] == null);
  const wrong = !t.source ? "Choose the coach." : unread ? `Check the ${unread}.` : handedWrong(now);
  const r = handedR(now, mid);
  /** The plan's prices stand in the boxes for the ones he left out, only while it is that plan. */
  const filled = (p: typeof px, from: HandedBeside["plan"], on: boolean) => {
    const next = { ...p };
    for (const k of PRICES) if (from && read[k] == null && from[k] != null && (on ? !p[k].trim() : p[k] === String(from[k]))) next[k] = on ? String(from[k]) : "";
    return next;
  };
  const tick = (on: boolean) => {
    setInto(on);
    setPx((p) => filled(p, plan, on));
  };
  const change = (patch: Partial<typeof t>) => {
    setT({ ...t, ...patch });
    if (into) setPx((p) => filled(p, plan, false));
    setInto(false);
    setBeside({ plan: null, others: [] });
    setState({});
  };
  const save = async () => {
    setState({ busy: true });
    try {
      const got = await (await apiRequest("POST", "/api/call-sheet/hand/save", { ...now, plan: into ? plan : null, seen: seenOf({ others, plan }) })).json();
      if (got.beside) {
        // Not saved: what there is of his is shown now, his plan offered first. The next press keeps what stands here then.
        const { plan: found } = got.beside as HandedBeside;
        setPx((p) => filled(into ? filled(p, plan, false) : p, found, !!found));
        setBeside(got.beside);
        setInto(!!found);
        return setState({ error: got.message });
      }
      setState({ id: got.id, already: got.already });
      invalidateCallSheet();
    } catch (err) {
      setState({ error: saidOf(err) });
    }
  };
  const held = handedCondition(now).hold === true;
  if (state.id)
    return (
      <p className="flex items-center gap-2 rounded-md border border-border p-3 text-sm" data-testid="text-hand-saved">
        <span className="font-medium">{t.instrument} {t.side}</span>
        <span className="text-muted-foreground">{state.already ? "already on the Call Sheet" : "saved"}</span>
        <a className="ml-auto text-primary" href={`#/calls/traders/${encodeURIComponent(`trade:${state.id}`)}`}>Open</a>
      </p>
    );
  return (
    <form
      className="space-y-2 rounded-md border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!wrong && !state.busy) void save();
      }}
      data-testid="form-hand"
    >
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <select aria-label="Coach" className={field} value={t.source ?? ""} onChange={(e) => change({ source: e.target.value || null })} data-testid="select-hand-coach">
          <option value="">Coach?</option>
          {handedCoaches(sources).map(([id, s]) => <option key={id} value={id}>{s.name}</option>)}
        </select>
        <input aria-label="Market" className={field} value={t.instrument} onChange={(e) => change({ instrument: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) })} />
        <select aria-label="Side" className={`${field} ${t.side === "long" ? "text-gain" : "text-loss"}`} value={t.side} onChange={(e) => change({ side: e.target.value as "long" | "short" })}>
          <option value="long">Long</option>
          <option value="short">Short</option>
        </select>
        <select aria-label="Status" className={field} value={t.status} onChange={(e) => change({ status: e.target.value as "open" | "planned" })}>
          <option value="open">In</option>
          <option value="planned">Waiting</option>
        </select>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {PRICES.map((k) => (
          <label key={k} className="text-[11px] capitalize text-muted-foreground">
            {k}{k === "entry" && now.zone ? ` ${now.zone.join("-")}` : ""}{into && plan && read[k] == null && plan[k] != null && px[k] === String(plan[k]) ? " (plan)" : ""}
            <input inputMode="decimal" className={`${field} text-foreground`} value={px[k]} onChange={(e) => setPx({ ...px, [k]: e.target.value })} data-testid={`input-hand-${k}`} />
          </label>
        ))}
      </div>
      {t.status === "planned" && (
        <label className="block text-[11px] text-muted-foreground">
          Waits for{held ? " (can't be checked: held until you let it go)" : ""}
          <input className={`${field} text-foreground`} value={t.condition ?? ""} maxLength={300} placeholder="4h close above 100" onChange={(e) => setT({ ...t, condition: e.target.value || null })} data-testid="input-hand-condition" />
        </label>
      )}
      {plan && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={into} onChange={(e) => tick(e.target.checked)} data-testid="check-hand-plan" />
          The waiting plan{plan.entry != null ? ` at ${plan.entry}` : ""}, now entered
        </label>
      )}
      {others.length > 0 && <p className="text-xs" data-testid="text-hand-others">{othersSay(others)}</p>}
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="tabular-nums" data-testid="text-hand-now">
          {t.timed ? `${new Date(t.postedAt).toDateString() === new Date().toDateString() ? "" : `${day(new Date(t.postedAt))} `}${clock(new Date(t.postedAt))}` : "No time shown, taken as now"}
          {mid != null && t.instrument === read.instrument && ` · ${mid}${r != null ? ` (${r >= 0 ? "+" : ""}${r.toFixed(1)}R)` : ""}`}
        </span>
        <span className={`ml-auto ${state.error ? "text-loss" : ""}`} role={state.error ? "alert" : undefined}>{state.error ?? wrong ?? (now.stop == null ? "No stop: not traded" : "")}</span>
        <button type="submit" disabled={!!wrong || state.busy} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50" data-testid="button-hand-save">
          {state.busy ? "Saving…" : others.length && !into ? "Save another" : "Save"}
        </button>
      </div>
    </form>
  );
}

/** A coach's post the hourly reading has not seen: pasted here, read into a trade, checked and kept. */
export function AddPost({ sources }: { sources: Record<string, CoachSource> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string; n: number; drafts: HandedDraft[] }>({ n: 0, drafts: [] });
  const picker = useRef<HTMLInputElement>(null);
  // Only the last post pasted counts: an answer to one before it, or to a window closed since, is dropped.
  const turn = useRef(0);
  const read = async (body: () => Promise<{ text?: string; note?: string; pictures?: string[] }>) => {
    const mine = ++turn.current;
    setState((s) => ({ n: s.n, drafts: [], busy: true }));
    try {
      const got = await (await apiRequest("POST", "/api/call-sheet/hand/read", await body())).json();
      if (mine !== turn.current) return;
      setState({ n: mine, drafts: got.drafts, error: got.drafts.length ? undefined : got.update ? "An update on a running trade: only entries and plans are kept from here." : "No trade in it." });
    } catch (err) {
      if (mine === turn.current) setState({ n: mine, drafts: [], error: saidOf(err) });
    }
  };
  const take = (files: Iterable<File>): boolean => {
    const pics = Array.from(files).filter((f) => f.type.startsWith("image/")).slice(0, 3);
    if (!pics.length) return false;
    const said = text.trim();
    void read(async () => ({ pictures: await Promise.all(pics.map(fileToDownscaledDataUrl)), ...(said ? { note: said.slice(0, 1000) } : {}) }));
    return true;
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        turn.current++;
        setText("");
        setState((s) => ({ n: s.n, drafts: [] }));
      }}
    >
      <DialogTrigger asChild>
        <button type="button" className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary" data-testid="button-add-post">Add post</button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-xl"
        onPaste={(e) => {
          if (take(e.clipboardData.files)) e.preventDefault();
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          take(e.dataTransfer.files);
        }}
      >
        <DialogTitle className="text-base">Add a coach's post</DialogTitle>
        <textarea
          autoFocus
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim() && !state.busy) void read(async () => ({ text }));
          }}
          placeholder="Paste a screenshot or the post's text"
          aria-label="The post"
          className="w-full resize-y rounded-md border border-border bg-background p-2 text-sm"
          data-testid="input-hand-post"
        />
        <div className="flex items-center gap-3 text-xs">
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={(e) => { take(e.target.files ?? []); e.target.value = ""; }} />
          <button type="button" className="text-primary" onClick={() => picker.current?.click()}>Choose a picture</button>
          <span className={`ml-auto ${state.error ? "text-loss" : "text-muted-foreground"}`} aria-live="polite" data-testid="text-hand-state">{state.busy ? "Reading…" : state.error}</span>
          <button type="button" disabled={!text.trim() || state.busy} onClick={() => void read(async () => ({ text }))} className="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-secondary disabled:opacity-50" data-testid="button-hand-read">Read</button>
        </div>
        {state.drafts.map((d, i) => <Read key={`${state.n}-${i}`} draft={d} sources={sources} />)}
      </DialogContent>
    </Dialog>
  );
}
