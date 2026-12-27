/**
 * The chart's keys, as on TradingView: type a timeframe and Enter, Alt and a letter for a drawing tool, a letter for
 * the symbol search, "?" for the list. With several charts on a page, the one under the pointer or last clicked
 * takes them. The logic is in lib/chart-keys; this listens, shows what is typed and flashes a miss.
 */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { DrawingManager } from "lightweight-charts-drawing";
import { chartKey, pickTf, shortcutList } from "@/lib/chart-keys";

export type ChartKeysOpts = {
  terminalTabs?: boolean;
  /** The timeframes the chart offers, as its row names them. */
  timeframes?: readonly string[];
  onTimeframe?: (tf: string) => void;
  /** The page's symbol search: open it with this letter in it. */
  onLetter?: (ch: string) => void;
};

/* Every chart on the page, and the one last under the pointer or clicked. */
const charts: object[] = [];
let current: object | null = null;
/* The app's G arms the next key for a second and a half: that key is not ours. */
let gAt = 0;
const seen = new WeakMap<KeyboardEvent, boolean>();
/** Whether this key follows the app's G: worked out once per key, however many charts hear it. */
function afterGOf(e: KeyboardEvent): boolean {
  const known = seen.get(e);
  if (known != null) return known;
  const after = Date.now() - gAt < 1500;
  gAt = !after && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "g" ? Date.now() : 0;
  seen.set(e, after);
  return after;
}

/* Per chart: whether a key is its own. */
const taking = new WeakMap<HTMLElement, () => { mine: boolean; ours: boolean; search: boolean }>();
/**
 * Whether the chart in `el` takes a key: a letter where the pointer is over it or clicked last (or the page is a
 * chart's, with its own symbol search), Ctrl+Z also after a click on the bars around it.
 */
export function takesKey(el: HTMLElement | null, what: "letter" | "undo"): boolean {
  const s = el ? taking.get(el)?.() : undefined;
  return !!s && (s.mine || (s.ours && (what === "undo" || s.search)));
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function ChartKeys({ host, dm, opts }: { host: MutableRefObject<HTMLDivElement | null>; dm: DrawingManager | null; opts?: ChartKeysOpts }) {
  const [buf, setBuf] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const live = useRef({ buf, help, dm, opts });
  live.current = { buf, help, dm, opts };

  useEffect(() => {
    const me = {};
    charts.push(me);
    let mine = false; // the pointer is over this chart, or its last click was here
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const area = () => host.current?.parentElement ?? null;
    const enter = () => {
      current = me;
      mine = true;
    };
    const press = (e: PointerEvent) => {
      mine = !!area()?.contains(e.target as Node);
      if (mine) current = me;
    };
    const leave = () => {
      mine = false;
    };
    const flashFor = (text: string) => {
      setFlash(text);
      setTimeout(() => setFlash((f) => (f === text ? null : f)), 1200);
    };
    // Several charts: the one under the pointer or last clicked; else the first.
    const isOurs = () => charts.length === 1 || current === me || ((current == null || !charts.includes(current)) && charts[0] === me);
    const at = host.current;
    if (at) taking.set(at, () => ({ mine, ours: isOurs(), search: !!live.current.opts?.onLetter }));
    const key = (e: KeyboardEvent) => {
      if (typing(e.target) || !host.current) return;
      const afterG = afterGOf(e);
      if (e.repeat && e.key !== "Backspace") return;
      if (!isOurs()) return;
      const s = live.current;
      if (s.help && e.key === "Escape") {
        setHelp(false);
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const act = chartKey(e, s.buf, { symbolSearch: !!s.opts?.onLetter, afterG });
      if (!act) return;
      // The help list is the app's too: the chart's only when the pointer is on it.
      if (act.type === "help" && !mine) return;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      clearTimeout(quiet);
      switch (act.type) {
        case "buffer":
          take();
          setBuf(act.buf);
          setFlash(null);
          quiet = setTimeout(() => setBuf(""), 4000);
          break;
        case "cancel":
          take();
          setBuf("");
          break;
        case "commit": {
          take();
          setBuf("");
          const r = pickTf(act.buf, s.opts?.timeframes ?? []);
          if ("tf" in r && s.opts?.onTimeframe) s.opts.onTimeframe(r.tf);
          else flashFor(`no ${"tf" in r ? r.tf : r.missing}`);
          break;
        }
        case "tool":
          if (!s.dm) return;
          take();
          s.dm.setTool(act.tool as any);
          break;
        case "help":
          take();
          setHelp((h) => !h);
          break;
        case "symbol":
          // Not taken: the open search gets the letter itself.
          s.opts?.onLetter?.(act.ch);
          break;
      }
    };
    const el = area();
    el?.addEventListener("pointerenter", enter);
    el?.addEventListener("pointerleave", leave);
    document.addEventListener("pointerdown", press, true);
    // Capture, so a typed timeframe's Enter is not also a list's "open the selected trade".
    window.addEventListener("keydown", key, true);
    return () => {
      clearTimeout(quiet);
      if (at) taking.delete(at);
      charts.splice(charts.indexOf(me), 1);
      if (current === me) current = null;
      el?.removeEventListener("pointerenter", enter);
      el?.removeEventListener("pointerleave", leave);
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [host]);

  const box = "pointer-events-none absolute left-1/2 top-3 z-[7] -translate-x-1/2 rounded border border-border bg-card/95 px-2 py-1 font-mono text-[13px] shadow-sm";
  return (
    <>
      {buf && (
        <div className={box} data-testid="chart-keys-buffer">
          {buf}
        </div>
      )}
      {!buf && flash && (
        <div className={`${box} text-muted-foreground`} data-testid="chart-keys-flash">
          {flash}
        </div>
      )}
      {help && (
        <div className="absolute left-1/2 top-3 z-20 max-h-[85%] w-80 max-w-full -translate-x-1/2 overflow-auto rounded border border-border bg-card/95 px-3 py-2 text-[12px] shadow-sm" onClick={() => setHelp(false)} data-testid="chart-keys-help">
          {shortcutList(!!opts?.onLetter, opts?.terminalTabs).map(([k, what]) => (
            <div key={k} className="flex gap-3 leading-5">
              <span className="w-28 shrink-0 font-mono text-muted-foreground">{k}</span>
              <span>{what}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
