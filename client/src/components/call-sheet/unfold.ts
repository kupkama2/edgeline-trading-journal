import { useCallback, useState } from "react";

/** Which one item of a list is unfolded under its row: clicking the row again folds it back. */
export function useUnfold() {
  const [id, setId] = useState<string | null>(null);
  const toggle = useCallback((x: string) => setId((c) => (c === x ? null : x)), []);
  return { id, toggle, close: useCallback(() => setId(null), []) };
}
