/**
 * Whose levels are on the chart: the coaches in their groups, first-tier ones first, in the owner's order. A
 * group's box switches the whole group; "All" switches everyone on, or off when everyone already is. The groups
 * are moved up and down; their order is kept per account in this browser.
 */
import { useState } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import type { Tier } from "@shared/call-sheet-view";

type Coach = { id: string; name: string; color: string; on: boolean; here: boolean; group: string; tier: Tier };
const GROUP_KEY = () => scopedKey("edgeline.terminal.coach-groups.v1");
const OTHERS = "Others";
const TIER_RANK: Record<Tier, number> = { t1: 0, other: 1, muted: 2 };

const readGroups = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(GROUP_KEY()) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/**
 * The groups in the owner's order; new ones after, the ones with more first-tier coaches first, "Others" last.
 * `named`, the Call Sheet's own list: only those groups have a section, the rest go under "Others", in that order.
 */
export function orderGroups(all: Coach[], saved: string[], named: string[] = []): { name: string; coaches: Coach[] }[] {
  const by = new Map<string, Coach[]>();
  for (const c of all) {
    const g = !c.group ? OTHERS : named.length && !named.includes(c.group) ? OTHERS : c.group;
    by.set(g, [...(by.get(g) ?? []), c]);
  }
  const t1 = (g: string) => (by.get(g) ?? []).filter((c) => c.tier === "t1").length;
  const listed = named.filter((g) => by.has(g) && !saved.includes(g));
  const rest = Array.from(by.keys()).filter((g) => !saved.includes(g) && !listed.includes(g)).sort((a, b) => (a === OTHERS ? 1 : b === OTHERS ? -1 : t1(b) - t1(a) || a.localeCompare(b)));
  // Others not named: last, after the named ones.
  if (named.length && by.has(OTHERS) && !named.includes(OTHERS) && !saved.includes(OTHERS)) {
    rest.splice(rest.indexOf(OTHERS), 1);
    rest.push(OTHERS);
  }
  return [...saved.filter((g) => by.has(g)), ...listed, ...rest].map((name) => ({
    name,
    // Stable sort: within a tier, the owner's own order (the order `all` comes in).
    coaches: [...(by.get(name) ?? [])].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]),
  }));
}

export function CoachPicker({ all, toggle, only, swap, named }: { all: Coach[]; toggle: (id: string) => void; only: (ids: string[]) => void; swap: (a: string, b: string) => void; named?: string[] }) {
  const [saved, setSaved] = useState(readGroups);
  const groups = orderGroups(all, saved, named);
  const onIds = all.filter((c) => c.on).map((c) => c.id);
  const everyOn = onIds.length === all.length;
  const moveGroup = (i: number, by: -1 | 1) => {
    const names = groups.map((g) => g.name);
    const j = i + by;
    if (j < 0 || j >= names.length) return;
    [names[i], names[j]] = [names[j], names[i]];
    setSaved(names);
    try {
      localStorage.setItem(GROUP_KEY(), JSON.stringify(names));
    } catch {
      /* kept for this visit only */
    }
  };
  const setGroup = (ids: string[], on: boolean) => only(on ? Array.from(new Set([...onIds, ...ids])) : onIds.filter((id) => !ids.includes(id)));
  const here = all.filter((c) => c.here).map((c) => c.id);
  const btn = "rounded border border-border px-1.5 py-0.5 text-[11px] text-sky-400 hover:bg-secondary";
  return (
    <>
      <div className="flex flex-wrap gap-1 border-b border-border/60 px-1 pb-1.5">
        <button type="button" onClick={() => only(everyOn ? [] : all.map((c) => c.id))} className={btn} data-testid="coach-set-all">
          {everyOn ? "None" : "All"}
        </button>
        <button type="button" onClick={() => only(here)} className={btn} data-testid="coach-set-on-this-market">
          On this market
        </button>
      </div>
      {groups.map((g, gi) => {
        const ids = g.coaches.map((c) => c.id);
        const nOn = g.coaches.filter((c) => c.on).length;
        return (
          <div key={g.name} className="mt-1" data-testid={`coach-group-${g.name.toLowerCase().replace(/\s+/g, "-")}`}>
            <div className="flex items-center gap-2 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-muted-foreground">
              <input
                type="checkbox"
                checked={nOn === ids.length}
                ref={(el) => {
                  if (el) el.indeterminate = nOn > 0 && nOn < ids.length;
                }}
                onChange={() => setGroup(ids, nOn < ids.length)}
                aria-label={`Show ${g.name}`}
                data-testid={`check-group-${g.name.toLowerCase().replace(/\s+/g, "-")}`}
              />
              <span className="flex-1 truncate">{g.name}</span>
              <span className="tabular-nums normal-case">
                {nOn}/{ids.length}
              </span>
              <button type="button" disabled={gi === 0} onClick={() => moveGroup(gi, -1)} className="px-0.5 hover:text-foreground disabled:opacity-20" aria-label={`Move ${g.name} up`} data-testid={`group-up-${gi}`}>
                ▲
              </button>
              <button type="button" disabled={gi === groups.length - 1} onClick={() => moveGroup(gi, 1)} className="px-0.5 hover:text-foreground disabled:opacity-20" aria-label={`Move ${g.name} down`} data-testid={`group-down-${gi}`}>
                ▼
              </button>
            </div>
            {g.coaches.map((c, i) => {
              const prev = g.coaches[i - 1];
              const next = g.coaches[i + 1];
              return (
                <div key={c.id} className="flex items-center gap-2 rounded py-0.5 pl-4 pr-1.5 hover:bg-secondary/60" data-testid={`coach-row-${c.id}`}>
                  <input type="checkbox" checked={c.on} onChange={() => toggle(c.id)} aria-label={`Show ${c.name}`} data-testid={`check-coach-${c.id}`} />
                  <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.color }} />
                  <span className={`min-w-0 flex-1 truncate ${c.here ? "text-foreground" : "text-muted-foreground"}`} title={c.here ? c.name : `${c.name} · nothing on this market`}>
                    {c.name}
                  </span>
                  {c.tier === "t1" && <span className="shrink-0 text-[10px] text-muted-foreground/70">T1</span>}
                  {/* Moves only within the same tier, so the list stays tier first. */}
                  <button type="button" disabled={!prev || prev.tier !== c.tier} onClick={() => prev && swap(c.id, prev.id)} className="shrink-0 px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-20" aria-label={`Move ${c.name} up`} data-testid={`coach-up-${c.id}`}>
                    ▲
                  </button>
                  <button type="button" disabled={!next || next.tier !== c.tier} onClick={() => next && swap(c.id, next.id)} className="shrink-0 px-0.5 text-muted-foreground hover:text-foreground disabled:opacity-20" aria-label={`Move ${c.name} down`} data-testid={`coach-down-${c.id}`}>
                    ▼
                  </button>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
