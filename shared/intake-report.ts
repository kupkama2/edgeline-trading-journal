import type { ParsedPost, StoredPost, Usage } from "./call-sheet-intake";

export interface Comparison {
  id: string;
  coach: string | null;
  text: string;
  postedAt: string;
  original: { model: string; kind: string; reading?: StoredPost["reading"] };
  media?: { sent: number; skipped: number; omitted: number };
  opus: ParsedPost;
  changes: string[];
  elapsed: number;
  passages: number;
  cost: number | null;
}

export interface IntakeReport {
  posts: number;
  words: number;
  measured: number;
  tokens: number;
  cost: number | null;
  delivery: number[];
  completion: number[];
  published?: number[];
  previous?: Comparison[];
  shadow?: { enabled: boolean; done: number; failed: number; pending: number };
  week: { saved: number; edited: number; eligible: number };
  missingMedia?: number;
  candidates: string[];
  available: number;
  drain: boolean;
}

// Standard global API rates per million tokens. Leave unfamiliar rates unknown.
export function estimate(usage: Usage[]) {
  const rates: Record<string, number> = { "claude-opus-5-5": 4, "claude-sonnet-5-5": 2, "claude-haiku-5-5": 0.1 };
  let total = 0;
  for (const {model, input, output} of usage) {
    if (!Object.hasOwn(rates, model) || input > 100000) return null;
    total += rates[model] * (input + 5 * output) / 1e6;
  }
  return usage.length ? total : null;
}

export function differences(post: StoredPost, opus: ParsedPost) {
  const changed: string[] = [];
  if (post.result?.kind !== opus.kind) changed.push("classification");
  const original = post.status === "noise" ? undefined : post.reading;
  const before = original?.trades ?? [];
  const after = opus.trades;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const k of ["instrument","side","status","entry","entryHigh","stop","invalidation","target","r"] as const) {
    if (!same(before.map(t => t[k]), after.map(t => t[k]))) changed.push(k);
  }
  const levels = (items: ParsedPost["items"]) => items.map(i => [i.instrument,i.bias,i.levels.map(l => [l.kind,l.price,l.priceHigh])]);
  if (!same(levels(original?.items ?? []), levels(opus.items))) changed.push("call levels / bias");
  return changed;
}
