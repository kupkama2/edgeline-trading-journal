/** The position tool's two colours. For a long and a short alike: the target zone grey, the stop zone blue. */
export const POS_GREY = "#636363";
export const POS_BLUE = "#0C3299";
/**
 * Positions drawn with the target blue and the stop grey (a long between 13 Dec 2026 and this change, a short
 * before it) take the colours as they are now. Only a drawing in exactly that default pair is changed; one he
 * recoloured or gave a template keeps its own.
 */
export function swapOldPositionColours(json: string): string {
  try {
    const list = JSON.parse(json);
    if (!Array.isArray(list)) return json;
    let changed = false;
    for (const d of list) {
      const st = d?.style;
      if (!st || st.edgelineTemplate || (d.kind !== "long-position" && d.kind !== "short-position")) continue;
      const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
      if (same(st.targetColor, POS_BLUE) && same(st.stopColor, POS_GREY)) {
        st.targetColor = POS_GREY;
        st.stopColor = POS_BLUE;
        changed = true;
      }
    }
    return changed ? JSON.stringify(list) : json;
  } catch {
    return json;
  }
}
