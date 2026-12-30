import { useState } from "react";
import { usePublicMode } from "@/lib/public-mode";
import { JumpResults } from "./jump-results";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import type { PlaceGroup } from "@/components/v3/nav";

const key = (k: string) => (k === "," ? "," : k.toUpperCase());

/** Ctrl K: every place by name, and a new trade. Loaded the first time it is opened. */
export default function JumpPalette({ trading, groups, onClose, go }: { trading: boolean; groups: PlaceGroup[]; onClose: () => void; go: (href: string, external?: boolean) => void }) {
  const [query, setQuery] = useState("");
  const { isPublic } = usePublicMode();
  const search = trading && !isPublic;
  const places = groups.flatMap(g => g.places);
  return (
    <CommandDialog open onOpenChange={(o) => !o && onClose()}>
      <CommandInput aria-label="Search Edgeline" value={query} onValueChange={setQuery} placeholder={search ? "Find a market, trade, coach or page…" : "Jump to a page…"} data-testid="v3-jump-input" />
      <CommandList>
        <CommandEmpty>No matches.</CommandEmpty>
        {search && query.trim() && <JumpResults query={query}
          terminal={places.some(p => p.href === "/terminal")}
          calls={places.some(p => p.href === "/calls" || p.href === "/calls/desk")}
          jump={href => {onClose(); go(href);}} />}
        {groups.map((g) => (
          <CommandGroup key={g.name} heading={g.name}>
            {g.places.map((p) => (
              <CommandItem
                key={p.href}
                value={p.label}
                onSelect={() => {
                  onClose();
                  go(p.href, p.external);
                }}
              >
                <p.icon className="mr-2 h-4 w-4" />
                {p.label}
                <span className="ml-auto font-mono text-[11px] text-muted-foreground">G {key(p.key)}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        <CommandGroup heading="Do">
          <CommandItem
            value="New trade"
            onSelect={() => {
              onClose();
              go("/trade/new");
            }}
          >
            New trade
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">N</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
