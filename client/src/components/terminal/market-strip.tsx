import { useEffect, useRef, useState } from "react";
import { ChevronDown, Columns2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { arrange, groups, namedPair, tabId, type DropZone, type MarketTab } from "@/lib/market-tabs";

const item = "flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-xs hover:bg-secondary focus-visible:bg-secondary disabled:opacity-40";
const presets: [string, string, string, MarketTab["feed"]][] = [
  ["Indices", "NQ", "ES", "sheet"], ["Commodities", "xyz:GOLD", "xyz:SILVER", "hyperliquid"],
];
const short = (m: MarketTab) => m.symbol.replace(/^xyz:/, "");
// The phone toolbar directly below the tabs already shows the active interval.
const caption = (m: MarketTab, active: boolean) => <>{short(m)} <span className={active ? "max-sm:sr-only font-normal text-muted-foreground" : "font-normal text-muted-foreground"}>{m.interval}</span></>;

export function MarketStrip({ tabs, active, save, open, warm, cancel, narrow }: {
  tabs: MarketTab[]; active: string; save: (tabs: MarketTab[]) => void; open: (tab: MarketTab) => void;
  warm: (tab: MarketTab) => void; cancel: () => void; narrow: boolean;
}) {
  const list = groups(tabs);
  const [menu, setMenu] = useState("");
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);
  // Focus back on the button would scroll the strip away from the pair just opened.
  const picked = useRef(false);
  const [target, setTarget] = useState("");
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = selected.current;
    const strip = el?.closest<HTMLElement>('[data-testid="terminal-sheet-tickers"]');
    if (!el || !strip) return;
    const reveal = () => {
      const box = el.getBoundingClientRect(), parent = strip.getBoundingClientRect();
      if (box.left < parent.left) strip.scrollLeft += box.left - parent.left - 4;
      else if (box.right > parent.right) strip.scrollLeft += box.right - parent.right + 4;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [active, tabs]);
  function apply(next: MarketTab[], pick?: MarketTab) {
    cancel();
    setMenu("");
    save(next);
    if (pick) open(pick);
  }
  function move(from: string, to: string, zone: DropZone) {
    const next = arrange(tabs, from, to, zone);
    // Keep the trading chart on its current market when combining its tab.
    apply(next, zone === "pair" && active !== from && active !== to ? next.find(t => tabId(t) === to) : undefined);
  }
  function destination(e: React.PointerEvent, id: string, single: boolean) {
    const el = document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>("[data-market-tab]");
    const to = el?.dataset.marketTab;
    if (!el || !to || to === id) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX-rect.left)/rect.width;
    const pairable = single && list.some(g => tabId(g.left) === to && !g.right);
    const zone: DropZone = pairable && x > .25 && x < .75 ? "pair" : x < .5 ? "before" : "after";
    return {to, zone};
  }
  return <>
    <Popover open={menu === "views"} onOpenChange={v => setMenu(v ? "views" : "")}>
      <PopoverTrigger asChild>
        <button type="button" className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label="Paired views" title="Paired views"><Columns2 size={15}/></button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-1.5" onCloseAutoFocus={e => { if (picked.current) e.preventDefault(); picked.current = false; }}>
        {presets.map(([name, a, b, feed]) => {
          const tab = (symbol: string) => ({ symbol, interval: "15m", feed });
          const next = namedPair(tabs, tab(a), tab(b), name, active);
          return <button key={name} type="button" className={item} onClick={() => { picked.current = true; apply(next, next[next.length-2]); }}>
            {name}<span className="text-muted-foreground">{short(tab(a))} / {short(tab(b))}</span>
          </button>;
        })}
        <p className="border-t px-2 pt-2 text-[11px] text-muted-foreground">{narrow ? "Tap either symbol. Charts sit side by side from 1024 px." : "Drop on a tab to pair. Drop at an edge to reorder. Select either symbol to make it primary."}</p>
      </PopoverContent>
    </Popover>
    {list.map(({left, right}, i) => {
      const id = tabId(left);
      const current = active === id || (right && active === tabId(right));
      const marker = target === id+"pair" ? "ring-1 ring-inset ring-primary" : target === id+"before" ? "shadow-[inset_2px_0_hsl(var(--primary))]" : target === id+"after" ? "shadow-[inset_-2px_0_hsl(var(--primary))]" : "";
      return <div key={id} ref={current ? selected : undefined} data-market-tab={id}
        className={`flex items-center rounded-md text-xs transition-colors ${marker} ${current ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/60"}`}>
        {left.pair?.name && <span className="pl-2 text-[11px] text-muted-foreground">{left.pair.name}</span>}
        {(right ? [left,right] : [left]).map(m => <button key={tabId(m)} type="button" title={m.feed+" · "+m.symbol+(right ? " · Make primary" : "")}
          className="cursor-grab select-none rounded px-2 py-1 font-semibold hover:text-foreground active:cursor-grabbing aria-pressed:text-foreground" aria-pressed={tabId(m) === active}
          onKeyDown={e => {
            if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || !["ArrowLeft","ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            const before = e.key === "ArrowLeft";
            const dest = list[i + (before ? -1 : 1)];
            if (dest) move(id, tabId(dest.left), before ? "before" : "after");
          }}
          onPointerDown={e => {
            ignoreClick.current = false;
            // Keep horizontal touch scrolling native. The menu exposes every drop action.
            if (e.pointerType === "touch" || !e.isPrimary || e.button !== 0) return;
            drag.current = {x:e.clientX, y:e.clientY, moved:false};
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e => {
            const start = drag.current;
            if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            if (!start.moved && Math.hypot(e.clientX-start.x,e.clientY-start.y)<5) return;
            start.moved = true;
            cancel();
            const dest = destination(e,id,!right);
            setTarget(dest ? dest.to+dest.zone : "");
          }}
          onPointerUp={e => {
            if (!drag.current?.moved) return;
            ignoreClick.current = true;
            const dest = destination(e,id,!right);
            drag.current = null;
            setTarget("");
            if (dest) move(id,dest.to,dest.zone);
          }}
          onLostPointerCapture={() => { drag.current = null; setTarget(""); }}
          onPointerEnter={() => warm(m)} onPointerLeave={cancel} onFocus={() => warm(m)} onBlur={cancel}
          onClick={e => { if (!e.detail || !ignoreClick.current) { cancel(); open(m); } }}>{caption(m, tabId(m) === active)}</button>)}
        <Popover open={menu === id} onOpenChange={v => setMenu(v ? id : "")}>
          <PopoverTrigger asChild><button type="button" className="rounded p-1 hover:bg-background" aria-label={short(left)+" tab options"}><ChevronDown size={12}/></button></PopoverTrigger>
          <PopoverContent align="start" className="max-h-80 w-52 overflow-auto p-1.5">
            {right && <form onSubmit={e => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("name")).trim();
              apply(tabs.map(t => t === left ? {...t, pair: {key:tabId(right), name}} : t));
            }} className="flex items-center gap-1 p-1 text-xs">
              <input name="name" aria-label="View name" maxLength={28} defaultValue={left.pair?.name} placeholder="View name" className="w-0 flex-1 rounded border bg-background p-1"/>
              <button type="submit" className="p-1 text-primary">Save</button>
            </form>}
            {[-1,1].map(n => <button key={n} type="button" className={item} disabled={!list[i+n]}
              onClick={() => move(id, tabId(list[i+n].left), n<0 ? "before" : "after")}>Move {n<0 ? "left" : "right"}</button>)}
            {right ? <button type="button" className={item} onClick={() => apply(tabs.map(t => t === left ? {...t,pair:undefined} : t))}>Separate tabs</button>
              : list.filter(g => !g.right && g.left !== left).map(g => <button type="button" key={tabId(g.left)} className={item} onClick={() => move(tabId(g.left),id,"pair")}>Pair with {short(g.left)} · {g.left.interval}</button>)}
            {!current && <button type="button" className={item} onClick={() => apply(tabs.filter(t => t !== left && t !== right))}>Close {right ? "pair" : "tab"}</button>}
          </PopoverContent>
        </Popover>
      </div>;
    })}
  </>;
}
