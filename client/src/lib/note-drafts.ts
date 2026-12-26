/**
 * Notes typed on a review row and not saved yet, by trade: a row closed and opened again still has them.
 *
 * Each is kept with the note the trade had when it was typed. A trade whose note has changed since (saved from
 * another page, or by the debrief) is never offered the old draft, or the next press would write it over the newer note.
 */
const drafts = new Map<number, { note: string; base: string }>();
/** The last save from here: until the trades are read again, the row still shows the note from before it. */
const saves = new Map<number, { before: string; after: string }>();
/** The note as it stands, when the row's copy is the one from before the last save. */
const current = (id: number, shown: string) => {
  const s = saves.get(id);
  return s && s.before === shown ? s.after : shown;
};

export const draftOf = (id: number, shown: string): string | undefined => {
  const d = drafts.get(id);
  const fits = d && (d.base === shown || d.base === current(id, shown));
  if (d && !fits) drafts.delete(id);
  return fits ? d.note : undefined;
};
/** `shown` counts only when the draft begins: a note changed while it is being typed does not make the draft newer. */
export const keepDraft = (id: number, note: string, shown: string) => void drafts.set(id, { note, base: drafts.get(id)?.base ?? current(id, shown) });
export const dropDraft = (id: number) => void drafts.delete(id);
/** A save went through, whether or not its row is still on screen: what it sent is no draft any more; words typed since are, on top of it. */
export const draftSaved = (id: number, sent: string, saved: { before: string; after: string }) => {
  saves.set(id, saved);
  const d = drafts.get(id);
  if (!d) return;
  if (d.note.trim() === sent.trim()) drafts.delete(id);
  else d.base = saved.after;
};
