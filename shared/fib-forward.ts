/**
 * A fib's levels as they matter now. Its newer end (the high a rising fib was drawn to, or follows) sets where
 * every level sits, so a level is only reached by price coming to it after that end was made. One not reached
 * yet is drawn from the last bars forward; one reached is drawn from that end, and fades where it was reached.
 */
export interface ForwardLevel {
  coeff: number;
  price: number;
  /** Where its line starts, ms. */
  from: number;
  /** When price first came to it after the fib's newer end, ms; null: not yet. */
  touch: number | null;
}

export function fibForward(points: { time: number; price: number }[], coeffs: number[], bars: { t: number; h: number; l: number }[], lead = 3): ForwardLevel[] {
  if (points.length < 2 || !bars.length) return [];
  const since = Math.max(Number(points[0].time), Number(points[1].time)) * 1000;
  let i0 = -1;
  for (let i = 0; i < bars.length && bars[i].t <= since; i++) i0 = i;
  const start = Math.max(0, i0);
  const near = Math.max(start, bars.length - 1 - lead);
  return coeffs.map((coeff) => {
    const price = points[1].price + (points[0].price - points[1].price) * coeff;
    let touch: number | null = null;
    for (let i = i0 + 1; i < bars.length; i++)
      if (bars[i].l <= price && bars[i].h >= price) {
        touch = bars[i].t;
        break;
      }
    return { coeff, price, from: bars[touch != null ? start : near].t, touch };
  });
}
