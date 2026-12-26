import { useState } from "react";
import { DEFAULT_INDICATORS, IND_KEY, SETUP_VERSION, type Indicators } from "@/lib/chart-setup";
import { letGo } from "@/components/terminal/watchlist";
import type { Lens } from "@shared/terminal-inspection";

const help = {
  Trend: "Trend band and moving averages",
  Fib: "Latest confirmed swing · opposing swing for a trade",
  Overlap: "Fib pockets containing averages or coach levels",
  Clean: "Candles and trades",
};
const button = "rounded px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary aria-pressed:bg-secondary aria-pressed:text-foreground";

/** What to look at on the chart: shown while the mouse is on it, kept by a click. Clean only by a click: it puts drawing tools down. */
export function InspectionTools({ pin, setPin, peek, active, caution }: {
  pin: Lens | null; setPin: (l: Lens | null) => void; peek: (l: Lens | null) => void; active: Lens | null; caution: boolean;
}) {
  return <div role="group" aria-label="Inspect chart" className="flex items-center gap-px">
    {(Object.keys(help) as Lens[]).map(l => <button key={l} type="button" className={button}
      title={help[l] + " · click to pin"} aria-pressed={pin === l} data-testid={"inspect-" + l}
      style={active === l ? { color: "hsl(var(--primary))" } : undefined}
      onPointerEnter={e => { if (e.pointerType === "mouse" && l !== "Clean") peek(l); }}
      onPointerLeave={() => peek(null)}
      onFocus={e => { if (l !== "Clean" && e.currentTarget.matches(":focus-visible")) peek(l); }}
      onBlur={() => peek(null)}
      onClick={e => { peek(null); setPin(pin === l ? null : l); if (e.detail) letGo(); }}
      onKeyDown={e => { if (e.key === "Escape" && pin) { e.preventDefault(); peek(null); setPin(null); } }}
    >{l}{l === "Fib" && caution && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-primary" aria-label="Entry inside opposing pocket" />}</button>)}
  </div>;
}

export function IndicatorSlots({ current, apply }: { current: Indicators; apply: (next: Indicators) => void }) {
  const [notice, setNotice] = useState("");
  function slot(id: string, save: boolean) {
    const key = IND_KEY() + ".slot." + id;
    try {
      if (save) {
        localStorage.setItem(key,JSON.stringify({ v: SETUP_VERSION, settings: current }));
        setNotice("Saved " + id);
        return;
      }
      const data = JSON.parse(localStorage.getItem(key) ?? "null");
      const keys = Object.keys(DEFAULT_INDICATORS);
      if (data?.v !== SETUP_VERSION || !keys.every(k => typeof data.settings?.[k] === "boolean")) {
        setNotice("Save " + id + " first");
        return;
      }
      apply(Object.fromEntries(keys.map(k => [k,data.settings[k]])) as Indicators);
      setNotice("Applied " + id);
    } catch { setNotice("Storage unavailable"); }
  }
  return <div className="flex items-center gap-1">
    {["A","B"].map(id => <div key={id} className="rounded border">
      <button type="button" className={button} onClick={() => slot(id,false)}>Use {id}</button>
      <button type="button" className={button} onClick={() => slot(id,true)}>Save {id}</button>
    </div>)}
    <span role="status" className="text-[11px]">{notice}</span>
  </div>;
}
