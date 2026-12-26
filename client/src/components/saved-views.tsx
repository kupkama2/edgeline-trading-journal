import { useState } from "react";
import { Bookmark, X } from "lucide-react";
import type { z } from "zod";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { readViews } from "@/lib/view-presets";

export function SavedViews<T>({ storageKey, label, schema, current, restore }: {
  storageKey: string; label: string; schema: z.ZodType<T>; current: T | null; restore: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [rows, setRows] = useState(() => readViews(storageKey, schema));
  const persist = (next: typeof rows) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setRows(next);
      setName("");
      setError("");
    } catch { setError("Could not save in this browser."); }
  };
  const clean = name.trim();
  const exists = rows.some(r => r.name === clean);
  return <Popover open={open} onOpenChange={next => {
    if (next) { setRows(readViews(storageKey, schema)); setName(""); setError(""); }
    setOpen(next);
  }}>
    <PopoverTrigger asChild>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-secondary" aria-label={label} title={label}>
        <Bookmark size={14} /><span className="hidden sm:inline">{label}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-72 space-y-3 p-3 text-sm">
      <h3 className="font-semibold">{label}</h3>
      {!!rows.length && <div className="max-h-52 divide-y divide-border overflow-auto">
        {rows.map(row => <div key={row.name} className="flex items-center">
          <button type="button" className="h-10 min-w-0 flex-1 truncate rounded px-2 text-left hover:bg-secondary"
            onClick={() => {restore(row.value); setOpen(false);}}>{row.name}</button>
          <button type="button" aria-label={`Delete ${row.name}`} className="p-3 text-muted-foreground hover:text-loss"
            onClick={() => persist(rows.filter(r => r !== row))}><X size={14}/></button>
        </div>)}
      </div>}
      <form className="flex gap-2" onSubmit={e => {
        e.preventDefault();
        if (!clean || !current) return;
        const parsed = schema.safeParse(current);
        if (!parsed.success) return setError("This view cannot be saved. Check the symbols and filters.");
        persist([...rows.filter(r => r.name !== clean), {name:clean, value:parsed.data}]);
      }}>
        <input aria-label="View name" placeholder="Name this view" maxLength={40} className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2" value={name} onChange={e => setName(e.target.value)}/>
        <button disabled={!clean || !current} className="rounded-md bg-primary px-3 text-primary-foreground disabled:opacity-50">{exists ? "Replace" : "Save"}</button>
      </form>
      {error && <p role="alert" className="text-xs text-loss">{error}</p>}
    </PopoverContent>
  </Popover>;
}
