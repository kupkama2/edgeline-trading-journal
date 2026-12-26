/**
 * What changed in the Call Sheet's candles since a tab last read them, in place of all of them again.
 *
 * A price run rewrites every symbol's document and moves only its last bar or two. When a document is written
 * the server works out from which bar on it differs from the one before (changedFrom) and notes that beside the
 * number of the write (noteChange). A tab names the number it holds and is sent, for each symbol written since,
 * the bars from the earliest changed one on, with every other field as it is now (cutDoc); it puts them behind
 * the bars it has (mergeCandles). Numbers, never times: Yahoo rewrites days of bars, and old ones fall off the front.
 *
 * Sending a bar that had not changed does no harm, so whatever is in doubt is said to have changed.
 */
import type { CandleDoc } from "./call-sheet";

/** Every bar changed: the document goes whole. */
export const WHOLE = 0;
const COLUMNS = ["t", "o", "h", "l", "c"] as const;
type Column = (typeof COLUMNS)[number];
const columnsOf = (d: CandleDoc): Column[] => COLUMNS.filter((k) => Array.isArray(d[k]));

/** Bars in order, every column as long as the times: anything else (a task may push any shape) is only ever sent whole. */
function inOrder(d: CandleDoc | null | undefined): d is CandleDoc {
  if (!d || !Array.isArray(d.t) || !d.t.length || !(d.t[0] > 0)) return false;
  for (let i = 1; i < d.t.length; i++) if (!(d.t[i] > d.t[i - 1])) return false;
  return columnsOf(d).every((k) => d[k]!.length === d.t.length);
}

/** The time of the earliest bar that differs between two versions of a document, bars trimmed off the front aside. Past the last bar when none does. */
export function changedFrom(prev: CandleDoc | null | undefined, next: CandleDoc | null | undefined): number {
  if (!inOrder(prev) || !inOrder(next)) return WHOLE;
  const cols = columnsOf(next);
  if (cols.join() !== columnsOf(prev).join()) return WHOLE;
  const cut = prev.t.indexOf(next.t[0]);
  if (cut < 0) return WHOLE;
  const n = next.t.length;
  const m = prev.t.length - cut;
  for (let i = 0; i < Math.min(n, m); i++) if (cols.some((k) => prev[k]![cut + i] !== next[k]![i])) return Math.min(prev.t[cut + i], next.t[i]);
  return n > m ? next.t[m] : m > n ? prev.t[cut + n] : next.t[n - 1] + 1;
}

/** One symbol's writes: the number of each and the earliest bar it changed, oldest first. */
export type Changes = [gen: number, from: number][];
const KEEP = 12;
/** Note a write. An older one that reached no further back is covered by it; past a dozen, the two oldest become one that covers both. */
export function noteChange(list: Changes, gen: number, from: number): void {
  while (list.length && list[list.length - 1][1] >= from) list.pop();
  list.push([gen, from]);
  if (list.length > KEEP) list.splice(0, 2, [list[1][0], list[0][1]]);
}
/** The earliest bar changed after a number, or null when nothing was. What is left in the list goes up in both, so it is the first one past it. */
export const changedSince = (list: Changes, since: number): number | null => list.find(([gen]) => gen > since)?.[1] ?? null;

/** A document from its earliest changed bar on. `first` and `n`: where its bars begin now, and how many there are. */
export interface DocCut {
  from: number;
  first?: number;
  n?: number;
  doc: CandleDoc;
}
export interface CandleDelta {
  gen: number;
  changed: Record<string, DocCut>;
  removed: string[];
}

export function cutDoc(doc: CandleDoc, from: number): DocCut {
  if (from === WHOLE || !inOrder(doc)) return { from: WHOLE, doc };
  const at = doc.t.findIndex((t) => t >= from);
  const tail = { ...doc };
  for (const k of columnsOf(doc)) tail[k] = at < 0 ? [] : doc[k]!.slice(at);
  return { from, first: doc.t[0], n: doc.t.length, doc: tail };
}

/** The candles held with a change laid over them; a symbol it does not name keeps its very object. Null when they do not fit: the caller asks for all of them. */
export function mergeCandles(held: Record<string, CandleDoc>, delta: CandleDelta): Record<string, CandleDoc> | null {
  const out = { ...held };
  let added = false;
  for (const id of delta.removed) delete out[id];
  for (const [id, cut] of Object.entries(delta.changed)) {
    const old = held[id];
    added ||= !old;
    if (cut.from === WHOLE) {
      out[id] = cut.doc;
      continue;
    }
    const cols = columnsOf(cut.doc);
    if (!inOrder(old) || cols.join() !== columnsOf(old).join()) return null;
    const lo = old.t.findIndex((t) => t >= cut.first!);
    const end = old.t.findIndex((t) => t >= cut.from);
    const doc = { ...cut.doc };
    for (const k of cols) doc[k] = (lo < 0 ? [] : old[k]!.slice(lo, end < 0 ? undefined : end)).concat(cut.doc[k]!);
    if (doc.t.length !== cut.n || doc.t[0] !== cut.first) return null;
    out[id] = doc;
  }
  // The full answer lists the symbols by name.
  return added ? Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1))) : out;
}

/**
 * A document with its last bar alone, every other field as it is: all a page needs that only watches where price
 * is now (the alerts, which run on every page). A document with no bars, or of some other shape, goes as it is.
 */
export function lastBarOf(doc: CandleDoc): CandleDoc {
  if (!Array.isArray(doc?.t) || doc.t.length < 2) return doc;
  const out = { ...doc };
  for (const k of columnsOf(doc)) out[k] = doc[k]!.slice(-1);
  return out;
}
