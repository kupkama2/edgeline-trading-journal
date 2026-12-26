/** Where a scrolled list is: its position, its whole height, and the height of the window on it. */
interface Place {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Whether a list that grows at its end keeps showing the end, after it scrolled from `from` to where it is `now`.
 *
 * Any move up by the reader lets go, however small: a slow finger moves a few pixels between two pieces of an answer.
 * A list that got shorter (or a window that got taller) also moves up, but it comes to rest against the very end, and
 * that is not the reader leaving. Coming down to near the end takes hold again.
 */
export function followsEnd(follows: boolean, from: number, now: Place): boolean {
  const left = now.scrollHeight - now.scrollTop - now.clientHeight;
  if (left <= 2) return true;
  if (now.scrollTop < from) return false;
  if (now.scrollTop > from && left < 48) return true;
  return follows;
}
