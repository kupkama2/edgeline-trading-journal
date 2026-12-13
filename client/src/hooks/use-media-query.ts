import { useEffect, useState } from "react";

/** Whether a media query matches now, kept up to date as the window turns or is resized. */
export function useMediaQuery(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const q = window.matchMedia?.(query);
    if (!q) return;
    const set = () => setOn(q.matches);
    set();
    q.addEventListener("change", set);
    return () => q.removeEventListener("change", set);
  }, [query]);
  return on;
}
