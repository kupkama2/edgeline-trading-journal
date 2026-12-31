/**
 * A trade's chart as a PNG, drawn here with no browser and no native library: candles, the trade's lines
 * (entries, stop, targets) with their prices on the scale, and a title. For Telegram, where a picture is
 * what fits. The text is a small bitmap font: capitals, digits and a few signs.
 */
import { deflateSync } from "node:zlib";

export interface PngCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}
export interface PngLine {
  price: number;
  /** "#rrggbb". */
  color: string;
  label: string;
  dashed?: boolean;
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => {
  const x = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = x ? parseInt(x[1], 16) : 0x999999;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/* 5×7 glyphs, a row per string, "#" lit. */
const G: Record<string, string> = {
  "0": "01110 10001 10011 10101 11001 10001 01110",
  "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111",
  "3": "11110 00001 00001 01110 00001 00001 11110",
  "4": "00010 00110 01010 10010 11111 00010 00010",
  "5": "11111 10000 11110 00001 00001 10001 01110",
  "6": "00110 01000 10000 11110 10001 10001 01110",
  "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110",
  "9": "01110 10001 10001 01111 00001 00010 01100",
  A: "01110 10001 10001 11111 10001 10001 10001",
  B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110",
  D: "11100 10010 10001 10001 10001 10010 11100",
  E: "11111 10000 10000 11110 10000 10000 11111",
  F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111",
  H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110",
  J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001",
  L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001",
  N: "10001 10001 11001 10101 10011 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110",
  P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101",
  R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110",
  T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110",
  V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010",
  X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100",
  Z: "11111 00001 00010 00100 01000 10000 11111",
  ".": "00000 00000 00000 00000 00000 01100 01100",
  ",": "00000 00000 00000 00000 01100 00100 01000",
  "-": "00000 00000 00000 11111 00000 00000 00000",
  "+": "00000 00100 00100 11111 00100 00100 00000",
  ":": "00000 01100 01100 00000 01100 01100 00000",
  "/": "00001 00010 00010 00100 01000 01000 10000",
  "%": "11001 11010 00010 00100 01000 01011 10011",
  "·": "00000 00000 00000 01100 01100 00000 00000",
  "×": "00000 10001 01010 00100 01010 10001 00000",
  "(": "00010 00100 01000 01000 01000 00100 00010",
  ")": "01000 00100 00010 00010 00010 00100 01000",
  $: "00100 01111 10100 01110 00101 11110 00100",
  "−": "00000 00000 00000 11111 00000 00000 00000",
  " ": "00000 00000 00000 00000 00000 00000 00000",
};

class Canvas {
  readonly px: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
    bg: Rgb,
  ) {
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) this.px.set(bg, i * 3);
  }
  dot(x: number, y: number, c: Rgb, a = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    for (let k = 0; k < 3; k++) this.px[i + k] = a >= 1 ? c[k] : Math.round(this.px[i + k] * (1 - a) + c[k] * a);
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: Rgb, a = 1) {
    const [xa, xb] = [Math.round(Math.min(x0, x1)), Math.round(Math.max(x0, x1))];
    const [ya, yb] = [Math.round(Math.min(y0, y1)), Math.round(Math.max(y0, y1))];
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) this.dot(x, y, c, a);
  }
  hline(x0: number, x1: number, y: number, c: Rgb, dash = 0, thick = 1) {
    for (let x = Math.round(x0); x <= x1; x++) if (!dash || Math.floor((x - x0) / dash) % 2 === 0) for (let k = 0; k < thick; k++) this.dot(x, y + k, c);
  }
  /** Text in the bitmap font, `s` pixels a dot; returns its width. Lower case is drawn as capitals. */
  text(str: string, x: number, y: number, c: Rgb, s = 2): number {
    let at = x;
    for (const ch of str.toUpperCase()) {
      const g = G[ch] ?? G[" "];
      g.split(" ").forEach((row, r) => {
        for (let k = 0; k < 5; k++) if (row[k] === "1") this.rect(at + k * s, y + r * s, at + k * s + s - 1, y + r * s + s - 1, c);
      });
      at += 6 * s;
    }
    return at - x;
  }
}
export const textWidth = (str: string, s = 2) => str.length * 6 * s;

/* ------------------------------- PNG encoding ------------------------------ */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function png(c: Canvas): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(c.w, 0);
  ihdr.writeUInt32BE(c.h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((c.w * 3 + 1) * c.h);
  for (let y = 0; y < c.h; y++) {
    raw[y * (c.w * 3 + 1)] = 0;
    raw.set(c.px.subarray(y * c.w * 3, (y + 1) * c.w * 3), y * (c.w * 3 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))]);
}

/* --------------------------------- the chart -------------------------------- */

export const fmtPx = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: x >= 1000 ? 1 : x >= 10 ? 2 : x >= 1 ? 4 : 6, useGrouping: false });

/**
 * Candles with the trade's lines, the latest bar at the right. `entryAt` (ms) marks where the trade began.
 * The price range takes in the candles and every line, so the stop and target are always on the picture.
 */
/** A trade's box as the Terminal draws it: red from the entry to the stop, green to the target, from when it began. */
export interface PngBox {
  /** Ms: the bar it starts at. */
  from: number;
  /** Ms: the bar it ends at; to the right edge without one. */
  to?: number | null;
  entry: number;
  stop: number | null;
  target: number | null;
  /** Fainter: an order still waiting for its fill. */
  waiting?: boolean;
}

export function tradeChartPng(p: { title: string; candles: PngCandle[]; lines: PngLine[]; boxes?: PngBox[]; entryAt?: number | null; /** The price now, as a faint line of its own. */ now?: number | null; width?: number; height?: number }): Buffer {
  const W = p.width ?? 960;
  const H = p.height ?? 540;
  const bg = rgb("#0f121a");
  const grid = rgb("#212531");
  const dim = rgb("#8b93a7");
  // Edgeline's chart palette: candles light grey up and blue down, the stop blue, the target gold.
  const up = rgb("#b2b5be");
  const down = rgb("#2962ff");
  const c = new Canvas(W, H, bg);
  const top = 40;
  const bottom = H - 16;
  const right = W - 118;
  const left = 10;
  c.text(p.title, left, 12, rgb("#e5e7eb"), 2);

  const bars = p.candles.slice(-140);
  const lines: PngLine[] = p.now != null && p.now > 0 ? [...p.lines, { price: p.now, color: "#8b93a7", label: "", dashed: true }] : p.lines;
  const prices = [...bars.flatMap((b) => [b.h, b.l]), ...lines.map((l) => l.price)].filter((x) => Number.isFinite(x) && x > 0);
  if (!prices.length) {
    c.text("NO PRICES", left, H / 2, dim, 3);
    return png(c);
  }
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (hi === lo) [lo, hi] = [lo * 0.99, hi * 1.01];
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * (bottom - top);

  // A few round prices across, faint.
  const step = niceStep((hi - lo) / 6);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    c.hline(left, right, Math.round(y(v)), grid);
    // Not under one of the trade's own prices, nor where the second of two close ones is moved down to.
    if (!lines.some((l) => Math.abs(y(l.price) - y(v)) < (lines.some((o) => o !== l && Math.abs(y(o.price) - y(l.price)) < 18) ? 36 : 18))) c.text(fmtPx(v), right + 8, Math.round(y(v)) - 7, dim, 2);
  }

  const n = Math.max(bars.length, 1);
  const slot = (right - left - 6) / n;
  const bodyW = Math.max(1, Math.floor(slot * 0.66));
  const xOf = (i: number) => left + slot * i + slot / 2;
  /** The bar a moment falls in: the last one that had begun by then, -1 before the first. */
  const barAt = (ms: number) => bars.reduce((at, b, i) => (b.t <= ms ? i : at), -1);
  if (p.entryAt != null && bars.length) {
    const i = barAt(p.entryAt);
    if (i >= 0) for (let yy = top; yy < bottom; yy += 6) c.rect(xOf(i), yy, xOf(i), yy + 2, dim);
  }
  // The boxes behind the candles, from their bar to the right edge.
  for (const box of p.boxes ?? []) {
    // Whole bars, the one it began in to the one it ended in: never less than one wide.
    const i = barAt(box.from);
    const x0 = i >= 0 ? xOf(i) - slot / 2 : left;
    const x1 = box.to == null ? right : Math.max(xOf(barAt(box.to)) + slot / 2, x0);
    const a = box.waiting ? 0.1 : 0.16;
    if (box.stop != null) c.rect(x0, y(box.entry), x1, y(box.stop), rgb("#2962ff"), a);
    if (box.target != null) c.rect(x0, y(box.entry), x1, y(box.target), rgb("#f5c542"), a);
  }
  bars.forEach((b, i) => {
    const col = b.c >= b.o ? up : down;
    const x = xOf(i);
    c.rect(x, y(b.h), x, y(b.l), col);
    c.rect(x - bodyW / 2, y(Math.max(b.o, b.c)), x + bodyW / 2 - (bodyW > 1 ? 1 : 0), Math.max(y(Math.min(b.o, b.c)), y(Math.max(b.o, b.c)) + 1), col);
  });

  // The trade's lines across, their price on the scale and their name at the left end of the scale.
  const placed: number[] = [];
  // The names over the lines: one too near another already drawn goes to its left.
  const named: { y: number; x0: number }[] = [];
  for (const l of [...lines].sort((a, b) => b.price - a.price)) {
    const col = rgb(l.color);
    const yy = Math.round(y(l.price));
    c.hline(left, right, yy, col, l.dashed ? 6 : 0, 2);
    let ty = yy - 8;
    while (placed.some((q) => Math.abs(q - ty) < 18)) ty += 18;
    placed.push(ty);
    const tag = fmtPx(l.price);
    c.rect(right + 2, ty, W - 2, ty + 16, col);
    c.text(tag, right + 6, ty + 2, bg, 2);
    if (l.label) {
      const w = textWidth(l.label, 2);
      let x1 = right - 4;
      for (const q of named) if (Math.abs(q.y - yy) < 16) x1 = Math.min(x1, q.x0 - 6);
      c.rect(x1 - w - 6, yy - 18, x1, yy - 3, bg, 0.75);
      c.text(l.label, x1 - w - 3, yy - 16, col, 2);
      named.push({ y: yy, x0: x1 - w - 6 });
    }
  }
  // The price now is named at the left: at the right its name would cover the very candles it is about.
  if (p.now != null && p.now > 0) {
    const yy = Math.round(y(p.now));
    c.rect(left, yy - 18, left + textWidth("NOW", 2) + 4, yy - 3, bg, 0.75);
    c.text("NOW", left + 2, yy - 16, dim, 2);
  }
  return png(c);
}

/** A running result as a line, zero marked: green while it is ahead, red while it is behind. */
export function curvePng(p: { title: string; points: number[]; width?: number; height?: number }): Buffer {
  const W = p.width ?? 960;
  const H = p.height ?? 420;
  const c = new Canvas(W, H, rgb("#0f121a"));
  const [top, bottom, left, right] = [48, H - 20, 14, W - 100];
  const last = p.points[p.points.length - 1];
  const col = rgb(last < 0 ? "#ef4444" : "#22c55e");
  c.text(p.title, left, 12, rgb("#e5e7eb"), 2);
  let lo = Math.min(0, ...p.points);
  let hi = Math.max(0, ...p.points);
  if (hi === lo) [lo, hi] = [-1, 1];
  const pad = (hi - lo) * 0.08;
  [lo, hi] = [lo - pad, hi + pad];
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * (bottom - top);
  const step = niceStep((hi - lo) / 5);
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    c.hline(left, right, Math.round(y(k * step)), rgb(k === 0 ? "#565d70" : "#212531"));
    c.text(`${k < 0 ? "−" : ""}$${fmtPx(Math.abs(k * step))}`, right + 8, Math.round(y(k * step)) - 7, rgb("#8b93a7"), 2);
  }
  const xOf = (i: number) => left + ((right - left) * i) / Math.max(1, p.points.length - 1);
  for (let x = left; x <= right; x++) {
    const at = ((x - left) / (right - left)) * (p.points.length - 1);
    const i = Math.min(p.points.length - 2, Math.floor(at));
    const v = p.points.length < 2 ? last : p.points[i] + (p.points[i + 1] - p.points[i]) * (at - i);
    c.rect(x, y(0), x, y(v), col, 0.14);
  }
  for (let i = 1; i < p.points.length; i++) {
    const [x0, y0, x1, y1] = [xOf(i - 1), y(p.points[i - 1]), xOf(i), y(p.points[i])];
    const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1));
    for (let k = 0; k <= n; k++) {
      const [x, yy] = [x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n];
      c.rect(x - 1, yy - 1, x + 1, yy + 1, col);
    }
  }
  return png(c);
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}
