import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import type { PlaceGroup } from "@/components/v3/nav";

const key = (k: string) => (k === "," ? "," : k.toUpperCase());

/** Ctrl K: every place by name, and a new trade. Loaded the first time it is opened. */
export default function JumpPalette({ groups, onClose, go }: { groups: PlaceGroup[]; onClose: () => void; go: (href: string, external?: boolean) => void }) {
  return (
    <CommandDialog open onOpenChange={(o) => !o && onClose()}>
      <CommandInput placeholder="Jump to a page…" data-testid="v3-jump-input" />
      <CommandList>
        <CommandEmpty>No page by that name.</CommandEmpty>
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
