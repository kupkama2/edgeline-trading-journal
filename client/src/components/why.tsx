import { useState } from "react";

/**
 * A card's explanation, folded behind two words.
 *
 * A card on the stats page used to open with a paragraph on how its figure
 * is worked, and the figure came after it. Read once, the paragraph is in
 * the way every time after: the number is what the card is for. So the
 * explanation is kept, word for word, and waits behind this until asked.
 */
export function Why({ children, label = "how this is worked", testId }: { children: React.ReactNode; label?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="mt-0.5 block text-left text-[11px] text-muted-foreground underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground"
        data-testid={testId ?? "why-toggle"}
      >
        {open ? "hide the explanation" : label}
      </button>
      {open && (
        <p className="mt-1 text-[12px] leading-snug text-muted-foreground" data-testid="why-text">
          {children}
        </p>
      )}
    </>
  );
}
