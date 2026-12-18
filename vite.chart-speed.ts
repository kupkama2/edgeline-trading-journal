/**
 * Small rewrites of the two chart libraries, done as the bundle is built. Each saves work that was repeated on every
 * frame of a pan or zoom. A library version where a piece is no longer found stops the build rather than quietly
 * shipping the slower code: check the piece against the new version, or drop it.
 */
type Swap = readonly [find: string, put: string];

/** lightweight-charts-drawing (es build). */
const DRAWING: Swap[] = [
  // A label is measured on every frame; its width only changes with its text and font.
  [
    `function Yt(e, t, n, o) {
  return Ee || (Ee = document.createElement("canvas").getContext("2d")), Ee ? (vo ?? (vo = getComputedStyle(document.body).fontFamily), Ee.font = \`\${o ? "italic " : ""}\${n ? "bold " : ""}\${t}px \${vo}\`, Ee.measureText(e).width) : e.length * t * 0.6;
}`,
    `const __ytW = /* @__PURE__ */ new Map();
function Yt(e, t, n, o) {
  if (!(Ee || (Ee = document.createElement("canvas").getContext("2d")))) return e.length * t * 0.6;
  vo ?? (vo = getComputedStyle(document.body).fontFamily);
  const font = \`\${o ? "italic " : ""}\${n ? "bold " : ""}\${t}px \${vo}\`, key = font + "\\n" + e;
  let w = __ytW.get(key);
  if (w === void 0) {
    Ee.font = font, w = Ee.measureText(e).width;
    if (document.fonts && document.fonts.status !== "loaded") return w;
    __ytW.size > 4e3 && __ytW.clear(), __ytW.set(key, w);
  }
  return w;
}`,
  ],
  // The text baseline is looked up by the font string just set: reading context.font back is slow.
  [
    `  e.font = \`\${t.fontStyle === "italic" ? "italic " : ""}\${i} \${t.size}px \${t.family ?? n.fontFamily}\`, e.textAlign`,
    `  const __font = \`\${t.fontStyle === "italic" ? "italic " : ""}\${i} \${t.size}px \${t.family ?? n.fontFamily}\`;
  e.font = __font, e.textAlign`,
  ],
  [`r += Hf(e))`, `r += Hf(e, __font))`],
  [
    `function Hf(e) {
  let t = ti.get(e.font);
  if (t == null) {
    const n = e.measureText("H");
    t = (n.fontBoundingBoxAscent - n.fontBoundingBoxDescent) / 2, ti.set(e.font, t);
  }`,
    `function Hf(e, k) {
  let t = ti.get(k);
  if (t == null) {
    const n = e.measureText("H");
    t = (n.fontBoundingBoxAscent - n.fontBoundingBoxDescent) / 2;
    if (!document.fonts || document.fonts.status === "loaded") ti.set(k, t);
  }`,
  ],
  // A fib or a position box wholly off to one side of the view is neither built nor drawn.
  [
    `      const f = se(i, a, r);
      if (!f) continue;
      const h = this.selected.includes(a.id),`,
    `      const f = se(i, a, r);
      if (!f) continue;
      if (f.length >= 2 && (a.kind === "fib-retracement" || a.kind === "long-position" || a.kind === "short-position") && !this.selected.includes(a.id) && ((s = this.hovered) == null ? void 0 : s.id) !== a.id) {
        const x0 = Math.min(f[0].x, f[1].x), x1 = Math.max(f[0].x, f[1].x), fib = a.kind === "fib-retracement";
        if (x1 < -300 && !(fib && a.style.extendRight) || x0 > t + 300 && !(fib && a.style.extendLeft)) continue;
      }
      const h = this.selected.includes(a.id),`,
  ],
];

/** lightweight-charts (production build): the same prices are formatted on every frame (axis ticks, price lines). */
const ENGINE: Swap[] = [
  [
    `format(t){const i=t<0?"−":"";return t=Math.abs(t),i+this.Ts(t)}`,
    `format(t){const c=this.__fc??(this.__fc=new Map);let r=c.get(t);if(void 0===r){r=(t<0?"−":"")+this.Ts(Math.abs(t));c.size>2e3&&c.clear();c.set(t,r)}return r}`,
  ],
];

const swapAll = (code: string, swaps: Swap[], what: string) =>
  swaps.reduce((out, [find, put], i) => {
    const parts = out.split(find);
    if (parts.length !== 2) throw new Error(`${what} changed: speed rewrite ${i + 1} was not found once (vite.chart-speed.ts)`);
    return parts.join(put);
  }, code);

export const chartSpeed = () => ({
  name: "edgeline-chart-speed",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (/lightweight-charts-drawing[\\/]dist[\\/].*\.es\.js/.test(id)) return { code: swapAll(code, DRAWING, "lightweight-charts-drawing"), map: null };
    if (/lightweight-charts[\\/]dist[\\/]lightweight-charts\.production\.mjs/.test(id)) return { code: swapAll(code, ENGINE, "lightweight-charts"), map: null };
    return null;
  },
});
