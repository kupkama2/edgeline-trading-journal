/**
 * The Call Sheet's documents sent as what changed, not all of them again.
 *
 * A change on the server (one call parsed, a trade closed, the reader's own choice saved) used to bring the open tab
 * the whole sheet: about 3 MB of text for one document. The tab now names the number of the sheet it holds, and the
 * server answers with the documents written or deleted after it. The tab puts them into what it holds and checks the
 * result against how many documents the server has; anything that does not fit (a number the server does not know,
 * a neighbour the tab does not hold, a count that is off) is answered by reading the whole sheet, as before.
 */

/** The collections the page holds as lists, in the server's order, and as objects by id. */
export const SHEET_LISTS = ["calls", "trades", "videos"] as const;
export const SHEET_MAPS = ["days", "meta"] as const;
export type SheetList = (typeof SHEET_LISTS)[number];
export type SheetMap = (typeof SHEET_MAPS)[number];

/** A document of a list, and the id of the one before it in the server's order (null: it is the first). */
export interface ListChange {
  doc: { id: string; [k: string]: unknown };
  prev: string | null;
}
export interface SheetDelta {
  delta: true;
  /** The number the sheet was at when this was read: what the tab holds from now on. */
  gen: number;
  /** In the server's order, so each one's neighbour is in place before it. */
  lists: Record<SheetList, { changed: ListChange[]; removed: string[] }>;
  maps: Record<SheetMap, { changed: Record<string, unknown>; removed: string[] }>;
  /** How many documents each collection holds on the server now. */
  count: Record<SheetList | SheetMap, number>;
  /** What is said with every answer, whole. */
  copy: unknown;
  tokenSet: boolean;
}
/** What a tab holds: the full answer of GET /api/call-sheet. */
export type HeldSheet = { gen?: number; copy?: unknown; tokenSet?: boolean } & Record<SheetList, { id: string }[]> & Record<SheetMap, Record<string, unknown>>;

/** Was the answer what changed (to be merged), not the sheet itself? */
export const isSheetDelta = (x: unknown): x is SheetDelta => !!x && typeof x === "object" && (x as { delta?: unknown }).delta === true;

/**
 * What the tab holds with the changes put in: equal to the whole sheet read at that moment, in the same order.
 * Null when they do not fit what is held, and the whole sheet is to be read. A collection nothing changed in keeps
 * its identity, so what is worked out from it is not worked out again.
 */
export function mergeSheet<T extends HeldSheet>(held: T, d: SheetDelta): T | null {
  if (!held || !isSheetDelta(d) || typeof d.gen !== "number" || !d.lists || !d.maps || !d.count) return null;
  const out: Record<string, unknown> = { ...held, gen: d.gen, copy: d.copy, tokenSet: d.tokenSet };
  for (const name of SHEET_LISTS) {
    const part = d.lists[name];
    const before = held[name];
    if (!part || !Array.isArray(part.changed) || !Array.isArray(part.removed) || !Array.isArray(before)) return null;
    if (part.changed.length || part.removed.length) {
      // Out with everything named, then each one back in behind its neighbour.
      const named = new Set<string>(part.removed);
      for (const c of part.changed) {
        if (!c?.doc || typeof c.doc.id !== "string") return null;
        named.add(c.doc.id);
      }
      const list = before.filter((x) => !named.has(x.id));
      // Where each id stands; kept right by putting the changes in from the last to the first, so no index moves under one still to come.
      const at = new Map<string, number>();
      list.forEach((x, i) => at.set(x.id, i));
      const changedIds = new Set(part.changed.map((c) => c.doc.id));
      // A run of changed neighbours is placed behind the nearest one before it that did not change.
      const runs = new Map<number, ListChange["doc"][]>();
      let anchor = -2;
      for (const c of part.changed) {
        if (c.prev == null) anchor = -1;
        else if (!changedIds.has(c.prev)) {
          const i = at.get(c.prev);
          if (i == null) return null;
          anchor = i;
        } else if (anchor === -2 || runs.get(anchor)?.at(-1)?.id !== c.prev) return null;
        runs.set(anchor, [...(runs.get(anchor) ?? []), c.doc]);
      }
      const next: { id: string }[] = [...(runs.get(-1) ?? [])];
      list.forEach((x, i) => {
        next.push(x);
        const run = runs.get(i);
        if (run) next.push(...run);
      });
      out[name] = next;
    }
    if ((out[name] as unknown[]).length !== d.count[name]) return null;
  }
  for (const name of SHEET_MAPS) {
    const part = d.maps[name];
    const before = held[name];
    if (!part || !part.changed || !Array.isArray(part.removed) || !before || typeof before !== "object") return null;
    if (Object.keys(part.changed).length || part.removed.length) {
      const next: Record<string, unknown> = { ...before, ...part.changed };
      for (const id of part.removed) delete next[id];
      out[name] = next;
    }
    if (Object.keys(out[name] as object).length !== d.count[name]) return null;
  }
  return out as T;
}
