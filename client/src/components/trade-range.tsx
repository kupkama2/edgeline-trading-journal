import { priceRange, entryGap, distance, type PriceRange } from "@/lib/price-range";

export function TradeRange({ short, waiting, over, entries, ...levels }: PriceRange & { short?: boolean; /** The trade is closed: `mark` is where it was got out. */ over?: boolean; waiting?:boolean; entries?:(number|null)[] }) {
  const x = priceRange(levels, short, entries);
  if (!x) return <span className="block text-center text-xs text-muted-foreground" title="Insufficient levels">—</span>;
  const pending = waiting || x.entry == null;
  const beyond = !over && !pending && x.mark!=null && x.target!=null && x.mark>x.target;
  const protectedStop = !pending && x.entry!=null && x.stop!=null && x.stop>=x.entry;
  const stopLabel = protectedStop ? x.stop===x.entry ? "BE" : "SL+" : "SL";
  const description = over ? levels.mark == null ? "Exit not known" : `Exit ${distance(levels.mark, levels.entry) ?? "—"} from entry` : [
    beyond && "Price beyond target · fill unconfirmed",
    protectedStop && (x.stop===x.entry ? "Stop at breakeven" : "Stop in profit"),
    levels.mark == null && "Current price unavailable",
    ...(["stop", "entry", "target", "order"] as const).map(key => {
      const value = levels[key];
      if (value == null || (key === "entry" && value === levels.order)) return null;
      const gap = distance(value, levels.mark);
      return gap ? gap + " to " + key : key;
    }),
  ].filter(Boolean).join(" · ");
  const origin = x.entry ?? x.order;
  const segment = (a: number | null, b: number | null, color: string, move = false) =>
    a != null && b != null && <span className={(move ? "range-move " : "range-part ") + "absolute h-1 rounded-full " + color}
      style={{left: Math.min(a,b)*100+"%", width: Math.abs(a-b)*100+"%"}} />;
  return (
    <span role="img" title={description} aria-label={description} className="flex h-6 w-full items-center px-4 text-[10px] font-medium">
      <span className="range-track relative mx-1 h-1 flex-1 rounded-full bg-muted-foreground/25">
        {segment(origin, x.stop, protectedStop ? "bg-gain/40" : "bg-loss/40")}
        {segment(origin, x.target, pending ? "bg-muted-foreground/30" : "bg-gain/40")}
        {segment(origin, x.mark, pending ? "bg-foreground/60" : x.order != null ? "bg-primary" : (x.mark ?? 0) < (origin ?? 0) ? "bg-loss" : "bg-gain", true)}
        {x.stop != null && <span className={"absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 "+(protectedStop ? "bg-gain text-gain" : "bg-loss text-loss")} style={{left:x.stop*100+"%"}}>
          <span className="absolute right-1 top-1.5 whitespace-nowrap">{stopLabel}</span>
        </span>}
        {x.target != null && <span className="absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 bg-gain" style={{left:x.target*100+"%"}}>
          <span className="absolute -top-3 left-1 whitespace-nowrap leading-none text-gain">{beyond ? "TP ›" : "TP"}</span>
        </span>}
        {x.entries?.map((v,i) => v == null || v === x.entry ? null : <span key={i} className="absolute -top-1.5 h-4 w-px bg-foreground" style={{left:v*100+"%"}}/>)}
        {x.entry != null && <span className="absolute -top-1.5 h-4 w-px bg-foreground" style={{left:x.entry*100+"%"}}/>}
        {x.mark != null && <span className="range-mark absolute -top-1 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-card bg-foreground" style={{left:x.mark*100+"%"}}/>}
        {x.order != null && <span className="absolute -top-2.5 -translate-x-1/2 border-x-[5px] border-t-[6px] border-x-transparent border-t-primary" style={{left:x.order*100+"%"}}/>}
      </span>
    </span>
  );
}

export function EntryGap({ entry, mark, zone }: Pick<PriceRange, "entry" | "mark"> & { zone?: { lo: number; hi: number } | null }) {
  const gap = entryGap(entry, mark, zone);
  return <span className="whitespace-nowrap text-xs font-medium tabular-nums text-foreground" title={gap.title} aria-label={gap.title}>{gap.text}</span>;
}
