import { useEffect, useState, type ReactNode } from "react";

/**
 * A small button that removes something, and so takes two presses.
 *
 * A 24px bin beside the rows of a list is easy to hit by accident, on a
 * phone most of all, and what it removed was gone with nothing asked. The
 * first press turns it into the question ("Remove?"), the second within
 * three seconds answers it, and left alone it goes back to the bin. On a
 * touch screen it is given a hit area a thumb can find.
 */
export function ConfirmButton({
  onConfirm,
  children,
  ask = "Remove?",
  label,
  disabled,
  className = "",
  testId,
}: {
  onConfirm: () => void;
  /** What it shows at rest: an icon. */
  children: ReactNode;
  /** What it asks once pressed. */
  ask?: string;
  /** Its name, for a screen reader and the tooltip. */
  label: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={armed ? `${label}: press again to confirm` : label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
      className={`relative inline-flex h-6 shrink-0 items-center justify-center rounded-md text-[11px] font-medium transition-colors after:absolute after:-inset-2 after:content-[''] disabled:opacity-40 sm:after:hidden ${
        armed ? "bg-destructive px-1.5 text-destructive-foreground" : "w-6 text-muted-foreground hover:text-destructive"
      } ${className}`}
      data-testid={testId}
      data-armed={armed ? "true" : undefined}
    >
      {armed ? ask : children}
    </button>
  );
}
