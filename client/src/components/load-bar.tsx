/**
 * A thin bar along the top of what is loading: it creeps toward 90% while the data is on its way (how long a fetch
 * takes is not known, so the creep slows as it goes), runs to the end when it arrives, then fades.
 */
import { useEffect, useRef, useState } from "react";

export function LoadBar({ loading, className = "" }: { loading: boolean; className?: string }) {
  const [p, setP] = useState(0);
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (loading) {
      setShown(true);
      setP(0.08);
      timer.current = setInterval(() => setP((v) => v + (0.9 - v) * 0.06), 100);
      return () => {
        if (timer.current) clearInterval(timer.current);
      };
    }
    if (!shown) return;
    setP(1);
    const t = setTimeout(() => {
      setShown(false);
      setP(0);
    }, 350);
    return () => clearTimeout(t);
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`pointer-events-none h-0.5 overflow-hidden transition-opacity duration-300 ${shown && p < 1 ? "opacity-100" : "opacity-0"} ${className}`} role="progressbar" aria-hidden={!shown} aria-valuenow={Math.round(p * 100)} data-testid="load-bar">
      <div className="h-full bg-primary transition-[width] duration-200 ease-out" style={{ width: `${p * 100}%` }} />
    </div>
  );
}
