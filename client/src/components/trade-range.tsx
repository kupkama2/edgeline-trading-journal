import { priceRange, entryGap, distance, type PriceRange } from "@/lib/price-range";

export function TradeRange({ short, waiting, entries, ...levels }: PriceRange & { short?: boolean; waiting?:boolean; entries?:(number|null)[] }) {
  const x = priceRange(levels, short, entries);
  if (!x) return <span className="block text-center text-xs text-muted-foreground" title="Insufficient levels">—</span>;
  const description = [
    levels.mark == null && "Current price unavailable",
    ...(["stop", "entry", "target", "order"] as const).map(key => {
      const value = levels[key];
      if (value == null || (key === "entry" && value === levels.order)) return null;
      const gap = distance(value, levels.mark);
      return gap ? gap + " to " + key : key;
    }),
  ].filter(Boolean).join(" · ");
  const origin = x.entry ?? x.order;
  const segment = (a: number | null, b: number | null, color: string) =>
    a != null && b != null && <span className={"absolute h-1 rounded-full " + color}
      style={{left: Math.min(a,b)*100+"%", width: Math.abs(a-b)*100+"%"}} />;
  return (
    <span role="img" title={description} aria-label={description} className="flex h-6 w-full items-center gap-2 px-1 text-[10px] font-medium">
      {x.stop != null && <span className="text-loss">SL</span>}
      <span className="relative mx-1 h-1 flex-1 rounded-full bg-muted-foreground/25">
        {segment(origin, x.stop, "bg-loss/40")}
        {segment(origin, x.target, waiting ? "bg-muted-foreground/30" : "bg-gain/40")}
        {segment(origin, x.mark, waiting ? "bg-foreground/60" : x.order != null ? "bg-primary" : (x.mark ?? 0) < (origin ?? 0) ? "bg-loss" : "bg-gain")}
        {x.stop != null && <span className="absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 bg-loss" style={{left:x.stop*100+"%"}}/>}
        {x.target != null && <span className="absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 bg-gain" style={{left:x.target*100+"%"}}/>}
        {x.entries?.map((v,i) => v == null || v === x.entry ? null : <span key={i} className="absolute -top-1.5 h-4 w-px bg-foreground" style={{left:v*100+"%"}}/>)}
        {x.entry != null && <span className="absolute -top-1.5 h-4 w-px bg-foreground" style={{left:x.entry*100+"%"}}/>}
        {x.mark != null && <span className="absolute -top-1 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-card bg-foreground" style={{left:x.mark*100+"%"}}/>}
        {x.order != null && <span className="absolute -top-2.5 -translate-x-1/2 border-x-[5px] border-t-[6px] border-x-transparent border-t-primary" style={{left:x.order*100+"%"}}/>}
      </span>
      {x.target != null && <span className="text-gain">TP</span>}
    </span>
  );
}

export function EntryGap({ entry, mark, zone }: Pick<PriceRange, "entry" | "mark"> & { zone?: { lo: number; hi: number } | null }) {
  const gap = entryGap(entry, mark, zone);
  return <span className="whitespace-nowrap text-xs font-medium tabular-nums text-foreground" title={gap.title} aria-label={gap.title}>{gap.text}</span>;
}
