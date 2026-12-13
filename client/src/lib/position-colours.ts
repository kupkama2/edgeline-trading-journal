/** The position tool's two colours, and the change of 13 Dec 2026: a long's target blue and stop grey, a short's the other way round. */
export const POS_GREY = "#636363";
export const POS_BLUE = "#0C3299";
/**
 * Positions drawn while a long's target was grey and a short's blue take the colours as they are now. Only a
 * drawing still in exactly the old default pair is changed; one he recoloured or gave a template keeps its own.
 */
export function swapOldPositionColours(json: string): string {
  try {
    const list = JSON.parse(json);
    if (!Array.isArray(list)) return json;
    let changed = false;
    for (const d of list) {
      const st = d?.style;
      if (!st || st.edgelineTemplate || (d.kind !== "long-position" && d.kind !== "short-position")) continue;
      const long = d.kind === "long-position";
      const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
      if (same(st.targetColor, long ? POS_GREY : POS_BLUE) && same(st.stopColor, long ? POS_BLUE : POS_GREY)) {
        st.targetColor = long ? POS_BLUE : POS_GREY;
        st.stopColor = long ? POS_GREY : POS_BLUE;
        changed = true;
      }
    }
    return changed ? JSON.stringify(list) : json;
  } catch {
    return json;
  }
}
