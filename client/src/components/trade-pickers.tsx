/**
 * Small pickers shared by the entry card and the trade dialogs: which account
 * a trade ran in, whose idea it was, which setup it was, and what went right.
 */
import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sparkles } from "lucide-react";
import { HIGHLIGHT_TAXONOMY } from "@shared/highlights";
import { SETUP_TAGS } from "@shared/setups";
import type { TradingStyle } from "@shared/schema";
import { styleColor } from "@/lib/style-filter";

const NEW_ACCOUNT = "__new__";
const NO_ACCOUNT = "__none__";

/**
 * Pick an account from the ones already used, or type a new one.
 *
 * A dropdown rather than a free field because the value is an identity: two
 * spellings of "Apex eval" are two accounts in every breakdown, and a picker
 * makes the common case (the account you traded yesterday) one click while
 * still allowing a genuinely new name. Choosing "New account…" swaps in a
 * text box; clearing it drops back to the list.
 */
export function AccountPicker({
  value,
  onChange,
  known,
  testIdPrefix = "account",
  placeholder = "e.g. Apex eval, Binance Futures",
  emptyLabel = "No account",
  newLabel = "+ New account…",
  size = "h-9 w-56 max-w-full",
}: {
  value: string;
  onChange: (v: string) => void;
  known: string[];
  testIdPrefix?: string;
  /** Overridden by the source picker, which asks a different question of the
      same shape: one identity, chosen from what you have used before. */
  placeholder?: string;
  emptyLabel?: string;
  newLabel?: string;
  /** Height and width of the box, so a form with h-8 fields can match it. */
  size?: string;
}) {
  // Typing mode is sticky while the box is non-empty, so a half-typed name
  // isn't yanked away the moment it matches nothing.
  const [typing, setTyping] = useState(false);
  const inList = value.trim() !== "" && known.includes(value.trim());

  if (typing || (value.trim() !== "" && !inList)) {
    return (
      <div className="flex items-center gap-1.5">
        <Input
          /* Only when the user asked for a new one. Focusing on mount would
             steal the caret at page load, because a remembered account looks
             "unknown" for the one render before the trade list arrives. */
          autoFocus={typing}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`${size} text-xs`}
          data-testid={`input-${testIdPrefix}`}
        />
        {known.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setTyping(false);
              onChange("");
            }}
            className="text-[10px] text-muted-foreground underline-offset-2 hover:underline"
            data-testid={`button-${testIdPrefix}-back`}
          >
            pick existing
          </button>
        )}
      </div>
    );
  }

  return (
    <Select
      value={value.trim() === "" ? NO_ACCOUNT : value}
      onValueChange={(v) => {
        if (v === NEW_ACCOUNT) {
          setTyping(true);
          onChange("");
        } else onChange(v === NO_ACCOUNT ? "" : v);
      }}
    >
      <SelectTrigger className={`${size} text-xs`} data-testid={`select-${testIdPrefix}`}>
        <SelectValue placeholder={emptyLabel} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_ACCOUNT} className="text-xs text-muted-foreground">
          {emptyLabel}
        </SelectItem>
        {known.map((a) => (
          <SelectItem key={a} value={a} className="text-xs" data-testid={`option-${testIdPrefix}-${a}`}>
            {a}
          </SelectItem>
        ))}
        <SelectItem value={NEW_ACCOUNT} className="text-xs text-primary">
          {newLabel}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

/**
 * Which book the trade belongs to, as a dropdown like the account and the
 * source beside it. The style's colour rides along as a dot, so the choice
 * reads the same here as on the filter bar.
 */
export function StylePicker({
  styles,
  value,
  onChange,
  allowNone = false,
  testIdPrefix = "style",
  size = "h-9 w-56 max-w-full",
}: {
  styles: TradingStyle[];
  value: number | null;
  onChange: (id: number | null) => void;
  /** A saved trade can legitimately belong to no book; a new one always gets one. */
  allowNone?: boolean;
  testIdPrefix?: string;
  size?: string;
}) {
  return (
    <Select
      value={value == null ? NO_ACCOUNT : String(value)}
      onValueChange={(v) => onChange(v === NO_ACCOUNT ? null : Number(v))}
    >
      <SelectTrigger className={`${size} text-xs`} data-testid={`select-${testIdPrefix}`}>
        <SelectValue placeholder="Unassigned" />
      </SelectTrigger>
      <SelectContent>
        {allowNone && (
          <SelectItem value={NO_ACCOUNT} className="text-xs text-muted-foreground">
            Unassigned
          </SelectItem>
        )}
        {styles.map((s) => (
          <SelectItem key={s.id} value={String(s.id)} className="text-xs" data-testid={`option-${testIdPrefix}-${s.id}`}>
            <span className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${styleColor(s.color).dot}`} />
              {s.name}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
