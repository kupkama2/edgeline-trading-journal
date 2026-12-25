/**
 * One coach's levels as a TradingView indicator of its own.
 *
 * The full "Levels" script is some 87 KB and is typed into TradingView by a model at every push. The reader mostly
 * needs one coach's levels, so that coach gets a few KB of Pine, built here from the same calls: per instrument, the
 * newest call of the last ten days that has levels for it, read by callForPine as the Call Sheet reads it.
 */
import { callForPine, pineHash, pragueDaysAgo } from "./call-sheet-pine";

export interface CoachPine {
  code: string;
  hash: string;
  bytes: number;
  levels: number;
  callsUpTo: string;
  notes: string[];
}

/** One level as packed: kind 0 a box, 1 a key level, 2 any other; plus 3 when dashed. `at` is where its label sits. */
interface Packed {
  at: number;
  text: string;
}

export const isCoachId = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9-]{2,30}$/.test(x);

/** Names one market goes by, under one key, and the futures roots each is charted as. */
const ALIAS: Record<string, string> = { MES: "ES", MNQ: "NQ", MYM: "YM", M2K: "RTY", CL: "OIL", MCL: "OIL", GOLD: "XAU", SILVER: "XAG" };
const ROOTS: Record<string, string[]> = { ES: ["ES", "MES"], NQ: ["NQ", "MNQ"], YM: ["YM", "MYM"], RTY: ["RTY", "M2K"], OIL: ["CL", "MCL"] };
const METALS: Record<string, string[]> = { XAU: ["XAU", "GOLD"], XAG: ["XAG", "SILVER"] };

/** Pine refuses a string literal over 4,096 characters. */
export const CHUNK = 3900;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A label as it can stand inside a Pine string: no quote, backslash, line break or separator of the packing. "tested"
 * goes, since it changes all day and would have the script pushed again for nothing; "Box:" and "(in box)" are drawn.
 */
export function pineLabel(raw: unknown): string {
  const s = String(raw ?? "")
    .replace(/\s*·\s*tested\b[\s\S]*$/i, "")
    .replace(/^\s*box\b\s*:?\s*/i, "")
    .replace(/\(in box\)/gi, "")
    .replace(/"/g, "'")
    .replace(/[\\|~\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]+/g, " ")
    .trim();
  const cut = Array.from(s).slice(0, 34).join("").trim();
  // "-" alone is how a box without a label is packed.
  return cut && cut !== "-" ? cut : "Level";
}

const isPrice = (x: unknown): x is number => typeof x === "number" && x > 0 && x < 1e12;
/** Never an exponent, never trailing zeros. */
const price = (n: number): string => n.toFixed(10).replace(/\.?0+$/, "");

function packLevels(levels: Record<string, any>[]): string[] {
  const good = levels.filter((l) => isPrice(l.price));
  const zones = good.filter((l) => isPrice(l.priceHigh));
  const singles = good.filter((l) => !isPrice(l.priceHigh));
  const inside = (z: Record<string, any>, p: number) => p >= z.price - 1e-9 && p <= z.priceHigh + 1e-9;
  const dashed = (l: Record<string, any>) => l.horizon === "scalp" || l.approx === true || l.inferred === true || l.confidence === "check";
  const out: Packed[] = [];
  for (const z of zones) {
    const name = pineLabel(z.label);
    // A zone whose edges carry its name is not named a third time.
    const named = singles.some((l) => inside(z, l.price) && pineLabel(l.label) === name);
    out.push({ at: (z.price + z.priceHigh) / 2, text: [dashed(z) ? 3 : 0, price(z.price), named ? "-" : name, price(z.priceHigh)].join("~") });
  }
  for (const l of singles) {
    const key = l.horizon !== "scalp" && (l.tradable === true || l.chartBox === true || /\(in box\)/i.test(String(l.label ?? "")) || zones.some((z) => z.horizon !== "scalp" && inside(z, l.price)));
    out.push({ at: l.price, text: [(key ? 1 : 2) + (dashed(l) ? 3 : 0), price(l.price), pineLabel(l.label)].join("~") });
  }
  out.sort((a, b) => a.at - b.at || byText(a.text, b.text));
  return Array.from(new Set(out.map((p) => p.text)));
}

/** Packed levels joined into strings short enough for Pine, never cutting a level in two. */
export function chunkLevels(packed: string[]): string[] {
  const out: string[] = [];
  for (const p of packed) {
    const last = out.length - 1;
    if (last >= 0 && out[last].length + 1 + p.length <= CHUNK) out[last] += `|${p}`;
    else out.push(p);
  }
  return out;
}

/** Which charts an instrument is drawn on: a future by its root, so the share with the ticker ES is not taken for it. */
function onChart(key: string): string {
  if (ROOTS[key]) return ROOTS[key].map((r) => `fut("${r}")`).join(" or ");
  return (METALS[key] ?? [key]).map((s) => `sym("${s}")`).join(" or ");
}

/** The coach's script, or null when no call of the last ten days has a level. */
export function coachPine(coach: string, calls: Record<string, any>[], now = Date.now()): CoachPine | null {
  const from = pragueDaysAgo(10, now);
  const notes: string[] = [];
  const newest = new Map<string, { date: string; at: string; packed: string[] }>();
  for (const raw of calls) {
    const date = String(raw.date ?? "");
    if (raw.source !== coach || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < from) continue;
    const byKey = new Map<string, Record<string, any>[]>();
    const items = callForPine(raw).items;
    for (const it of Array.isArray(items) ? items : []) {
      if (!Array.isArray(it?.levels)) continue;
      const name = String(it.instrument ?? "").toUpperCase().replace(/[^A-Z0-9._]/g, "");
      if (!name) continue;
      const key = ALIAS[name] ?? name;
      const levels = it.levels.filter((l: unknown) => l && typeof l === "object");
      const bad = levels.filter((l: Record<string, any>) => !isPrice(l.price)).length;
      if (bad) notes.push(`${date} ${key}: ${bad} without a usable price, left out.`);
      byKey.set(key, [...(byKey.get(key) ?? []), ...levels]);
    }
    byKey.forEach((levels, key) => {
      const packed = packLevels(levels);
      if (!packed.length) return;
      const c = { date, at: String(raw.at ?? ""), packed };
      const have = newest.get(key);
      // Two of the same moment: by content, so the order the documents came in never decides.
      const newer = !have || (byText(c.date, have.date) || byText(c.at, have.at) || byText(c.packed.join("|"), have.packed.join("|"))) > 0;
      if (newer) newest.set(key, c);
    });
  }
  if (!newest.size) return null;
  const drawn = Array.from(newest).sort((a, b) => byText(a[0], b[0]));
  const title = coach.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  const data = drawn.map(([key, c]) => [`    if ${onChart(key)}`, `        tip := "${title} ${c.date}"`, ...chunkLevels(c.packed).map((s) => `        array.push(data, "${s}")`)].join("\n"));
  const code = script(title, data.join("\n"), new Date(now).toISOString().slice(0, 16).replace("T", " "));
  return {
    code,
    hash: pineHash(code),
    bytes: Buffer.byteLength(code),
    levels: drawn.reduce((n, [, c]) => n + c.packed.length, 0),
    callsUpTo: drawn.map(([, c]) => c.date).sort().pop()!,
    notes: Array.from(new Set(notes)).sort(),
  };
}

/**
 * The script. No comments in it: every byte is typed again at each push. Drawn anew on every update of the last bar,
 * since Pine undoes what a bar drew when its next tick comes. Labels closer than their own height (taken from the
 * ATR, which grows with the timeframe as the visible range does) become one label, a line each.
 */
const script = (title: string, data: string, stamp: string): string => `//@version=6
// Generated from the Call Sheet on ${stamp}
indicator("${title} levels", overlay=true, max_lines_count=500, max_labels_count=500, max_boxes_count=500)
bool others = input.bool(true, "Other levels")
string txtSize = input.string(size.small, "Text size", options=[size.tiny, size.small, size.normal])
float gap = nz(ta.atr(14)) * 0.4
var array<line> lines = array.new<line>()
var array<box> boxes = array.new<box>()
var array<label> labels = array.new<label>()
fut(string r) => syminfo.type == "futures" and syminfo.root == r
sym(string s) => syminfo.ticker == s or syminfo.root == s or (syminfo.basecurrency == s and str.startswith(syminfo.currency, "USD"))
if barstate.islast
    array<string> data = array.new<string>()
    string tip = ""
${data}
    for x in lines
        line.delete(x)
    for x in boxes
        box.delete(x)
    for x in labels
        label.delete(x)
    array.clear(lines)
    array.clear(boxes)
    array.clear(labels)
    int x1 = math.max(0, bar_index - 300)
    int x2 = bar_index + 8
    label lb = na
    float first = 0.0
    float mid = 0.0
    int n = 0
    string txt = ""
    for part in data
        for lv in str.split(part, "|")
            array<string> f = str.split(lv, "~")
            int v = int(str.tonumber(array.get(f, 0)))
            int kind = v % 3
            float p = str.tonumber(array.get(f, 1))
            string t = array.get(f, 2)
            if kind == 2 and not others
                continue
            string sty = v > 2 ? line.style_dashed : line.style_solid
            color c = kind == 0 ? #e040fb : kind == 1 ? #ff9800 : #787b86
            string pt = str.tostring(p, format.mintick)
            if kind == 0
                float h = str.tonumber(array.get(f, 3))
                array.push(boxes, box.new(x1, h, x2, p, border_color=c, border_style=sty, extend=extend.right, bgcolor=color.new(c, 80)))
                pt := pt + "-" + str.tostring(h, format.mintick)
                p := (p + h) / 2
            else
                array.push(lines, line.new(x1, p, x2, p, color=c, style=sty, width=kind == 1 ? 2 : 1))
            if t == "-"
                continue
            t := t + " " + pt
            if n > 0 and p - mid < gap * (n + 1) / 2
                n := n + 1
                mid := (first + p) / 2
                txt := t + "\\n" + txt
                label.set_y(lb, mid)
                label.set_text(lb, txt)
                if kind == 1
                    label.set_textcolor(lb, c)
            else
                n := 1
                first := p
                mid := p
                txt := t
                lb := label.new(x2, p, t, color=#00000000, style=label.style_label_left, textcolor=c, size=txtSize, textalign=text.align_left, tooltip=tip)
                array.push(labels, lb)
`;
