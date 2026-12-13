/**
 * A drawn setup measured before the chat rates it: where the levels sit against the entry, the stop and the
 * targets, in R. The model judges; the distances are measured here, so it never has to do arithmetic on prices.
 *
 * Pure: numbers in, lines of text out.
 */

export interface CheckSetup {
  symbol: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  targets: number[];
  /** Market or limit; a live trade is "open". */
  entryType: "market" | "limit" | "open";
  interval: string;
}

export interface CheckLevel {
  price: number;
  /** The top of a zone, when it is one. */
  high?: number | null;
  /** What it is and whose: "VAH (Coach One)", "box (Coach Two)", "PDH". */
  name: string;
}

const fmt = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(+v.toPrecision(6)));
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const rr = (v: number) => `${v.toFixed(2)}R`;

/** The problems with the drawing itself, before any judgement: a stop on the wrong side, a target behind the entry. */
export function setupProblems(s: CheckSetup): string[] {
  const dir = s.side === "long" ? 1 : -1;
  const out: string[] = [];
  if (!(s.entry > 0) || !(s.stop > 0)) out.push("Entry and stop are needed.");
  else if ((s.entry - s.stop) * dir <= 0) out.push(`The stop is on the wrong side of the entry for a ${s.side}.`);
  for (const t of s.targets) if ((t - s.entry) * dir <= 0) out.push(`Target ${fmt(t)} is behind the entry for a ${s.side}.`);
  return out;
}

/**
 * The setup measured: risk in percent and in daily ATR, R to each target, and every level that matters to it,
 * sorted into where it sits: inside the risk (between entry and stop), just beyond the stop, in the way of
 * the first target, just short of or just past a target, and the nearest one on each side of the entry.
 * A zone counts by its nearer edge.
 */
export function setupFacts(s: CheckSetup, levels: CheckLevel[], dailyAtr: number | null, last: number | null): string[] {
  const dir = s.side === "long" ? 1 : -1;
  const risk = Math.abs(s.entry - s.stop);
  if (!(risk > 0)) return [];
  // In R from the entry, positive toward the targets.
  const inR = (p: number) => ((p - s.entry) * dir) / risk;
  const lines: string[] = [];
  const head = `${s.side === "long" ? "Long" : "Short"} ${s.symbol} on the ${s.interval} chart, ${s.entryType === "open" ? "already open" : s.entryType} entry ${fmt(s.entry)}, stop ${fmt(s.stop)}`;
  lines.push(`${head}: risk ${pct(risk / s.entry)} of price${dailyAtr ? `, ${(risk / dailyAtr).toFixed(2)} daily ATR (daily ATR ${fmt(dailyAtr)})` : ""}.`);
  if (s.targets.length) lines.push(`Targets: ${s.targets.map((t) => `${fmt(t)} (${rr(inR(t))}${dailyAtr ? `, ${(Math.abs(t - s.entry) / dailyAtr).toFixed(2)} daily ATR away` : ""})`).join(", ")}.`);
  else lines.push("No target set.");
  if (last != null && s.entryType === "limit") lines.push(`Price now ${fmt(last)}, ${rr(inR(last))} from the entry (positive is toward the target).`);

  // Each level once, by its edge nearest the entry, in R.
  const marks = levels
    .filter((l) => Number.isFinite(l.price) && l.price > 0)
    .map((l) => {
      const lo = Math.min(l.price, l.high ?? l.price);
      const hi = Math.max(l.price, l.high ?? l.price);
      const a = inR(lo);
      const b = inR(hi);
      const zone = hi > lo ? ` zone ${fmt(lo)}–${fmt(hi)}` : ` ${fmt(lo)}`;
      return { name: `${l.name}${zone}`, near: Math.abs(a) < Math.abs(b) ? a : b, far: Math.abs(a) < Math.abs(b) ? b : a, spans: a * b <= 0 };
    });
  const list = (xs: typeof marks) => xs.map((m) => `${m.name} (${m.spans ? "the entry is inside it" : rr(m.near)})`).join("; ");
  const t1 = s.targets.length ? inR(s.targets[0]) : null;
  const tLast = s.targets.length ? inR(s.targets[s.targets.length - 1]) : null;

  const atEntry = marks.filter((m) => m.spans || Math.abs(m.near) <= 0.15);
  if (atEntry.length) lines.push(`Levels at the entry (within 0.15R): ${list(atEntry)}.`);
  const inside = marks.filter((m) => !m.spans && m.near < -0.15 && m.near > -0.92);
  if (inside.length) lines.push(`Levels inside the risk, between entry and stop: ${list(inside)}.`);
  const atStop = marks.filter((m) => !m.spans && m.near <= -1 && m.near >= -1.35);
  if (atStop.length) lines.push(`Levels at or just beyond the stop (stop is -1R): ${list(atStop)}.`);
  const justBefore = marks.filter((m) => !m.spans && m.near <= -0.92 && m.near > -1);
  if (justBefore.length) lines.push(`Levels just in front of the stop, inside it: ${list(justBefore)}: the stop is not beyond them.`);
  if (t1 != null) {
    const inWay = marks.filter((m) => !m.spans && m.near > 0.15 && m.near < t1 - 0.1);
    lines.push(inWay.length ? `Levels between the entry and the first target: ${list(inWay)}.` : "No level between the entry and the first target.");
    const atT = marks.filter((m) => !m.spans && Math.abs(m.near - t1) <= 0.1);
    if (atT.length) lines.push(`Levels at the first target: ${list(atT)}.`);
    const past = marks.filter((m) => !m.spans && m.near < t1 - 0.1 && m.near > t1 - 0.5 && m.near > 0.15);
    if (past.length) lines.push(`Levels just short of the first target (the target sits past them): ${list(past)}.`);
    if (tLast != null && tLast !== t1) {
      const beyond = marks.filter((m) => !m.spans && m.near >= t1 + 0.1 && m.near < tLast - 0.1);
      if (beyond.length) lines.push(`Levels between the first and the last target: ${list(beyond)}.`);
    }
  }
  const ahead = marks.filter((m) => !m.spans && m.near > 0.15).sort((a, b) => a.near - b.near)[0];
  const behind = marks.filter((m) => !m.spans && m.near < -0.15).sort((a, b) => b.near - a.near)[0];
  lines.push(`Nearest level toward the target: ${ahead ? `${ahead.name} (${rr(ahead.near)})` : "none on the chart"}. Nearest toward the stop: ${behind ? `${behind.name} (${rr(behind.near)})` : "none on the chart"}.`);
  return lines;
}

/**
 * A long or short position drawn with the chart's position tool: the entry is its first point, the stop and
 * the target are distances from it (the tool's stopLevel and profitLevel, else the second point's distance).
 */
export function positionOf(d: { kind: string; points: { time: number; price: number }[]; style?: { stopLevel?: number; profitLevel?: number } | null }): { side: "long" | "short"; entry: number; stop: number; target: number; from: number; to: number } | null {
  if (d.kind !== "long-position" && d.kind !== "short-position") return null;
  const [p0, p1] = d.points;
  if (!p0 || !(p0.price > 0)) return null;
  const gap = p1 ? Math.abs(p1.price - p0.price) : 0;
  const stopD = d.style?.stopLevel ?? gap;
  const profitD = d.style?.profitLevel ?? gap;
  if (!(stopD > 0) || !(profitD > 0)) return null;
  const dir = d.kind === "long-position" ? 1 : -1;
  return { side: dir > 0 ? "long" : "short", entry: p0.price, stop: p0.price - dir * stopD, target: p0.price + dir * profitD, from: p0.time, to: p1?.time ?? p0.time };
}
