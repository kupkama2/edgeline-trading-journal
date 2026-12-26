export const primaryFib = (coeff: number) => coeff === 0.618 || coeff === 0.786;

/** Place the most important captions first. Move only horizontally so every
 * caption stays on its price. Coordinates here are CSS pixels. */
export function fibLane(used: number[][], y: number, width: number, inspecting: boolean, primary: boolean) {
  const count = inspecting ? 6 : primary ? 2 : 1;
  for (let i = 0; i < count && (i + 1) * 38 <= width; i++) {
    const lane = used[i] ??= [];
    if (lane.some(other => Math.abs(other - y) < 15)) continue;
    lane.push(y);
    return i;
  }
  return null;
}
