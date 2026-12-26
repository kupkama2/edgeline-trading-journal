import { useRef, useState } from "react";
import { Check, SlidersHorizontal, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useStyles, useTrades } from "@/lib/data";
import { knownAccounts, knownSources, OWN_IDEA, sameAccount, useStyleFilter } from "@/lib/style-filter";

type Choice = { name: string; selected: boolean; toggle: () => void };
function Choices({ label, items, reset, search = false }: {
  label: string; items: Choice[]; reset: () => void; search?: boolean;
}) {
  const [query, setQuery] = useState("");
  const shown = items.filter(i => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  const count = items.filter(i => i.selected).length;
  return (
    <fieldset className="min-w-0 space-y-1">
      <legend className="sr-only">{label}</legend>
      <div className="flex min-h-6 items-center justify-between">
        <b className="text-sm">{label}</b>
        {count > 0 && <button type="button" className="px-2 py-1 text-xs hover:underline" onClick={reset}>Clear {count}</button>}
      </div>
      {search && <input type="search" aria-label="Find a source" className="h-9 w-full rounded-md border bg-background px-2 text-sm" placeholder="Find a source" value={query} onChange={e => setQuery(e.target.value)} />}
      <div className="grid grid-cols-2 gap-1">
        {shown.map(({ name, selected, toggle }) => (
          <button type="button" key={name} title={name} aria-pressed={selected} onClick={toggle}
            className={`flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring ${selected ? "bg-secondary font-medium" : "text-muted-foreground hover:text-foreground"}`}>
            <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50"}`}>
              {selected && <Check className="h-3 w-3" />}
            </span>
            <span className="truncate">{name}</span>
          </button>
        ))}
      </div>
      {!shown.length && <p className="py-2 text-xs text-muted-foreground">No matching sources</p>}
    </fieldset>
  );
}

export function StatsFilters({ count }: { count: number }) {
  const { data: styles = [] } = useStyles();
  const { data: trades = [] } = useTrades();
  const { scope, book, setBook, clearStyles, clearAccounts, clearSources, toggleStyle, toggleAccount, toggleSource, evaluationAccounts } = useStyleFilter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // A style chosen before it was deleted still filters: it is listed so it can be let go.
  const listed = [...styles, ...scope.styleIds.filter(id => !styles.some(s => s.id === id)).map(id => ({ id, name: "Style " + id }))];
  const accounts = knownAccounts([...trades, ...scope.accounts.map(account => ({ account }))]);
  const sources = knownSources([...trades, ...scope.sources.filter(s => s !== OWN_IDEA).map(source => ({ source }))]);
  const tilt = trades.filter(t => t.tilt).length;
  const labels = [
    ...scope.styleIds.map(id => styles.find(s => s.id === id)?.name ?? "Style " + id),
    ...scope.accounts, ...scope.sources.map(s => s === OWN_IDEA ? "No source" : s),
    ...(book === "both" ? [] : [book === "plan" ? "Plan only" : "Tilt only"]),
  ];
  const reset = () => { clearStyles(); clearAccounts(); clearSources(); setBook("both"); };
  const names = (values: string[], selected: string[], toggle: (name: string) => void) =>
    values.map(name => ({ name: name === OWN_IDEA ? "No source" : name, selected: selected.some(x => sameAccount(x, name)), toggle: () => toggle(name) }));
  if (!labels.length && !styles.length && accounts.length < 2 && !evaluationAccounts.length && !sources.length && !tilt) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button ref={trigger} type="button" aria-label={labels.length ? "Filters · " + labels.join(", ") : "Filters"} title={labels.join(", ") || "Filter trades"} className="inline-flex h-9 min-w-0 items-center gap-2 rounded-md border border-border px-3 text-xs font-medium hover:bg-secondary">
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
            <span className="max-w-32 truncate sm:max-w-40">{labels.length ? labels[0] : "Filters"}</span>
            {labels.length > 1 && <span className="text-muted-foreground">+{labels.length - 1}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" collisionPadding={12} aria-label="Filter trades" className="flex max-h-[min(80dvh,var(--radix-popover-content-available-height))] w-[min(25rem,calc(100vw-24px))] flex-col overflow-hidden rounded-xl p-0">
          <div className="flex items-center justify-between border-b px-4 py-2 text-sm">
            <b>Filters</b>
            <button type="button" disabled={!labels.length} onClick={reset} className="p-2 text-xs hover:underline disabled:opacity-40">Reset filters</button>
          </div>
          <div className="space-y-4 overflow-y-auto overscroll-contain p-4">
            {!!listed.length && <Choices label="Style" reset={clearStyles} items={listed.map(s => ({ name:s.name, selected:scope.styleIds.includes(s.id), toggle:() => toggleStyle(s.id) }))} />}
            {(accounts.length > 1 || evaluationAccounts.length > 0 || scope.accounts.length > 0) && <div>
              <Choices label="Account" items={names(accounts, scope.accounts, toggleAccount)} reset={clearAccounts} />
              {!!evaluationAccounts.length && <p className="mt-1 text-xs text-muted-foreground">Evaluation accounts are excluded by default.</p>}
            </div>}
            {(sources.length > 0 || scope.sources.length > 0) && <Choices label="Source" items={names([OWN_IDEA, ...sources], scope.sources, toggleSource)} search={sources.length > 6} reset={clearSources} />}
            {(tilt > 0 || book !== "both") && <div role="group" aria-label="Trading plan" className="flex rounded-lg bg-secondary/60 p-1">
              {(["both","plan","tilt"] as const).map(key => <button key={key} type="button" aria-pressed={book === key} onClick={() => setBook(key)}
                className={`h-9 flex-1 rounded-md text-xs ${book === key ? "bg-card font-medium" : "text-muted-foreground hover:text-foreground"}`}>
                {key === "both" ? "All" : key === "plan" ? "Plan only" : "Tilt · " + tilt}
              </button>)}
            </div>}
          </div>
          <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs">
            <span aria-live="polite">{count} closed {count === 1 ? "trade" : "trades"}</span>
            <button type="button" className="rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground" onClick={() => setOpen(false)}>Done</button>
          </div>
        </PopoverContent>
      </Popover>
      {!!labels.length && !open && <button type="button" aria-label="Reset filters" onClick={() => { reset(); trigger.current?.focus(); }} className="rounded-md p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>}
    </div>
  );
}
