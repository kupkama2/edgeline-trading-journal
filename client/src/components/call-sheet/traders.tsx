import type { CallSheet } from "@/lib/call-sheet";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a symbol, a coach, a trade. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
}

export default function TradersSection(_props: SectionProps) {
  return <p className="py-10 text-center text-sm text-muted-foreground">Being built.</p>;
}
