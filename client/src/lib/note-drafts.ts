/**
 * Notes typed on a review row and not saved yet, by trade: a row closed and opened again still has them.
 *
 * Each is kept with the note the trade had when it was typed. A trade whose note has changed since (saved from
 * another page, or by the debrief) is never offered the old draft, or the next press would write it over the newer note.
 */
const drafts = new Map<number, { note: string; base: string }>();

export const draftOf = (id: number, saved: string): string | undefined => {
  const d = drafts.get(id);
  if (d && d.base !== saved) drafts.delete(id);
  return d?.base === saved ? d.note : undefined;
};
/** `saved` counts only when the draft begins: a note changed while it is being typed does not make the draft newer. */
export const keepDraft = (id: number, note: string, saved: string) => void drafts.set(id, { note, base: drafts.get(id)?.base ?? saved });
export const dropDraft = (id: number) => void drafts.delete(id);
/** A save went through, whether or not its row is still on screen: what it sent is no draft any more; words typed since are, on top of it. */
export const draftSaved = (id: number, sent: string, saved: string) => {
  const d = drafts.get(id);
  if (!d) return;
  if (d.note.trim() === sent.trim()) drafts.delete(id);
  else d.base = saved;
};
