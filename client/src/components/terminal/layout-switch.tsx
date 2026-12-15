/** How many charts the terminal shows, and how: one, two side by side, two stacked, or four. */
import { Columns2, LayoutGrid, Rows2, Square } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LAYOUTS, type Layout } from "@/lib/chart-layout";

const ICON = { "1": Square, "2h": Columns2, "2v": Rows2, "4": LayoutGrid } as const;
const NAME: Record<Layout, string> = { "1": "One chart", "2h": "Two side by side", "2v": "Two stacked", "4": "Four" };

export function LayoutSwitch({ value, onChange, className = "" }: { value: Layout; onChange: (l: Layout) => void; className?: string }) {
  const Now = ICON[value];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={`flex shrink-0 items-center rounded p-1 text-muted-foreground transition-colors hover:text-foreground ${className}`} title="Chart layout" data-testid="terminal-layout">
          <Now className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto gap-0.5 p-1">
        {LAYOUTS.map((l) => {
          const Icon = ICON[l];
          return (
            <button
              key={l}
              type="button"
              onClick={() => onChange(l)}
              aria-pressed={value === l}
              title={NAME[l]}
              className={`rounded p-1.5 transition-colors ${value === l ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              data-testid={`terminal-layout-${l}`}
            >
              <Icon className="h-4 w-4" />
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
