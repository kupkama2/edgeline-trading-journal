/**
 * Which row of the journal is selected, moved by the keyboard.
 *
 * The journal under the V3 layout always has one row selected, and the pane
 * under the list is that trade. These are the two moves: one row up or down,
 * and on to the next trade still waiting for its review.
 */

/** One step from the selected row, stopping at the ends. Null when the list is empty. */
export function stepSelection(order: number[], selected: number | null, by: 1 | -1): number | null {
  if (!order.length) return null;
  const at = selected == null ? -1 : order.indexOf(selected);
  if (at < 0) return order[0];
  return order[Math.max(0, Math.min(order.length - 1, at + by))];
}

/**
 * The next row still to be gone over: the first one after the selected row,
 * and round to the top when there is none below. Never the selected row
 * itself, so pressing it on the last one left says there is nowhere to go.
 */
export function nextUnreviewed(order: number[], selected: number | null, unreviewed: ReadonlySet<number>): number | null {
  const at = selected == null ? -1 : order.indexOf(selected);
  for (let i = 1; i <= order.length; i++) {
    const id = order[(at + i + order.length) % order.length];
    if (id !== selected && unreviewed.has(id)) return id;
  }
  return null;
}
