/**
 * A coach's notes on a symbol pulled apart for reading top down, the conclusion first: the one line the scan wrote
 * ("Waiting for a sweep of 47.2k to go long"), or else the sentences that say what price has to do and where it
 * leads ("Above 48,300 → recovery to 49,950"); then which way he leans, the plan, and the context (market read,
 * options, flows, stream notes) last, folded. The conclusion is in whatever words fit, not a fixed "if, then".
 * Pure text work: the stored call is never changed.
 */

export interface CallRead {
  /** The conclusion, first thing read: the scan's line, then any "this, then that" sentences pulled from the notes. */
  watch: string[];
  bias: string | null;
  plan: string[];
  context: string[];
  /** The item's free-text context, for the folded part. */
  intro: string | null;
}

const CONTEXT_HEAD = /^(context|options?|remarks?|notes?|flows?|funding|oi|open interest|sentiment|macro|news|background|live stream|stream|video|transcript|tz summary|summary|source|boxes|chart boxes|levels|digest)\b/;
// A sentence that names a condition on price and where it leads.
const COND = /^(?:if\b|above\b|below\b|over\b|under\b|a (?:break|loss|reclaim|close)\b|break(?:s|ing)?\b|lose|losing\b|loss of\b|reclaim(?:s|ing)?\b|hold(?:s|ing)?\b|acceptance\b|while\b)/i;
const LEADS = /(?::|→|->|=|\bthen\b|\bopens?\b|\btowards?\b|\btargets?\b|\bfor\b|\bto\b)/i;

/** Sentences of a line, without breaking prices like 48.3 or "$1.30355". */
function sentences(s: string): string[] {
  return s
    .split(/(?<=[.!?;])\s+(?=[A-Z$])/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** "Above $48,300: recovery towards $49,950." → "Above $48,300 → recovery towards $49,950". */
export function asWatch(s: string): string | null {
  const t = s.trim().replace(/[.;]+$/, "");
  if (!COND.test(t) || !/\d/.test(t) || !LEADS.test(t)) return null;
  const m = /^(.{3,90}?)\s*(?::|=|->|→)\s*(.+)$/.exec(t);
  return m ? `${m[1].trim()} → ${m[2].trim()}` : t;
}

export function readCall(plan: unknown, context: unknown, lead?: unknown): CallRead {
  const steps = Array.isArray(plan) ? plan.map(String).filter((x) => x.trim()) : [];
  const watch: string[] = typeof lead === "string" && lead.trim() ? [lead.trim()] : [];
  let bias: string | null = null;
  const out: string[] = [];
  const ctxLines: string[] = [];
  const take = (text: string): string => {
    // Pull the conditional sentences out of a line; what is left stays where it was.
    const rest: string[] = [];
    for (const s of sentences(text)) {
      const w = asWatch(s);
      if (w) {
        if (!watch.includes(w)) watch.push(w);
      } else rest.push(s);
    }
    return rest.join(" ");
  };
  for (const raw of steps) {
    const m = /^\s*([A-Za-z ]{3,24}):\s*(.+)$/.exec(raw);
    const head = m?.[1].trim().toLowerCase() ?? "";
    if (/^bias\b/.test(head) && !bias) {
      const left = take(m![2]);
      bias = left || null;
    } else if (CONTEXT_HEAD.test(head) || /^(live stream|stream|video|transcript|tz summary)\b/i.test(raw.trim())) ctxLines.push(raw);
    else if (asWatch(raw)) take(raw);
    else {
      const left = take(raw);
      if (left) out.push(left);
    }
  }
  return { watch, bias, plan: out, context: ctxLines, intro: typeof context === "string" && context.trim() ? context.trim() : null };
}
