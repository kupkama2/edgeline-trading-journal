/**
 * The style tab for the chart's own lines: colour and opacity, width, solid / dashed / dotted. Folded away until
 * opened; a dot marks a line changed from the template, and each one (or all) goes back to it.
 */
import { useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { LINE_DEFAULTS, LINE_IDS, lookColor, resetLineLooks, setLineLook, useChangedLines, useLineLooks, type LineDash, type LineId } from "@/lib/indicator-styles";

const DASHES: LineDash[] = ["solid", "dashed", "dotted"];

export function LineStyles() {
  const [open, setOpen] = useState(false);
  const looks = useLineLooks();
  const changed = useChangedLines();
  const groups = Array.from(new Set(LINE_IDS.map((id) => LINE_DEFAULTS[id].group)));
  return (
    <div data-testid="line-styles">
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1 font-medium" data-testid="line-styles-toggle">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          Line styles
        </button>
        {changed.length > 0 && (
          <button type="button" onClick={() => resetLineLooks()} className="ml-auto text-[11px] text-sky-400 hover:underline" data-testid="line-styles-reset">
            Reset all
          </button>
        )}
      </div>
      {open &&
        groups.map((g) => (
          <div key={g} className="mt-1.5">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{g}</div>
            {LINE_IDS.filter((id) => LINE_DEFAULTS[id].group === g).map((id: LineId) => {
              const d = LINE_DEFAULTS[id] as (typeof LINE_DEFAULTS)[LineId] & { noColor?: boolean; colorOnly?: boolean };
              const l = looks[id];
              return (
                <div key={id} className="flex items-center gap-1.5 py-0.5" data-testid={`line-style-${id}`}>
                  <span className="w-16 truncate text-muted-foreground">{d.label}</span>
                  {!d.noColor ? (
                    <input type="color" value={l.color} onChange={(e) => setLineLook(id, { color: e.target.value })} className="h-5 w-6 cursor-pointer rounded border border-border bg-transparent p-0" aria-label={`${d.label} colour`} data-testid={`line-color-${id}`} />
                  ) : (
                    <span className="w-6" />
                  )}
                  {!d.noColor && !d.colorOnly ? (
                    <input type="range" min={0.1} max={1} step={0.05} value={l.opacity} onChange={(e) => setLineLook(id, { opacity: Number(e.target.value) })} className="w-12" aria-label={`${d.label} opacity`} title={`${Math.round(l.opacity * 100)}%`} data-testid={`line-opacity-${id}`} />
                  ) : (
                    <span className="w-12" />
                  )}
                  {!d.colorOnly && (
                    <>
                      <select value={l.width} onChange={(e) => setLineLook(id, { width: Number(e.target.value) })} className="h-5 rounded border border-border bg-background px-0.5 text-[11px]" aria-label={`${d.label} width`} data-testid={`line-width-${id}`}>
                        {[1, 2, 3, 4].map((w) => (
                          <option key={w} value={w}>
                            {w}px
                          </option>
                        ))}
                      </select>
                      <select value={l.dash} onChange={(e) => setLineLook(id, { dash: e.target.value as LineDash })} className="h-5 rounded border border-border bg-background px-0.5 text-[11px]" aria-label={`${d.label} line`} data-testid={`line-dash-${id}`}>
                        {DASHES.map((x) => (
                          <option key={x} value={x}>
                            {x}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  {/* A sample of the line as drawn. */}
                  <svg width="22" height="8" className="ml-auto shrink-0" aria-hidden>
                    <line x1="0" x2="22" y1="4" y2="4" stroke={d.noColor ? "currentColor" : lookColor(l)} strokeWidth={d.colorOnly ? 3 : l.width} strokeDasharray={l.dash === "dashed" && !d.colorOnly ? "5 3" : l.dash === "dotted" && !d.colorOnly ? "1.5 2" : undefined} />
                  </svg>
                  <button type="button" disabled={!changed.includes(id)} onClick={() => resetLineLooks(id)} className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-0" aria-label={`Reset ${d.label}`} data-testid={`line-reset-${id}`}>
                    <RotateCcw className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
    </div>
  );
}
