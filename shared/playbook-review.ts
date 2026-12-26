import type { PilotPos } from "./pilot";

export const groups = ["Aligned", "Mixed", "Conflict", "Unclear"] as const;
export type Grade = typeof groups[number];
export type Check = {
  verdict: "match" | "conflict" | "unknown";
  explanation: string;
  source: string;
  path: string;
  version: number;
  rule: string;
  evidence: string;
};
export type Review = {
  key: string;
  at: number;
  source: string;
  instrument: string;
  tradeId?: string;
  side?: string;
  entry?: number | null;
  stop?: number | null;
  planned: boolean;
  model: string;
  fingerprint: string;
  automatic: boolean;
  checks: Check[];
  grade: Grade;
};
export type Feedback = "accurate" | "off";
export type ReviewView = {
  review?: Review;
  changed?: boolean;
  feedback?: Feedback;
  reason?: string;
  coach: string;
  model: string;
};
export function grade(checks: Check[]): Grade {
  const match = checks.some(c => c.verdict === "match");
  if (checks.some(c => c.verdict === "conflict")) return match ? "Mixed" : "Conflict";
  // A single supporting example is too little for an overall endorsement.
  return checks.filter(c => c.verdict === "match").length >= 2 && !checks.some(c => c.verdict === "unknown") ? "Aligned" : "Unclear";
}

export function results(reviews: Review[], positions: PilotPos[], ratings: Map<string, Feedback>) {
  const byId = new Map(positions.map(p => [p.id, p]));
  const rows = groups.map(name => ({ name, reviewed: 0, rated: 0, accurate: 0, closed: 0, wins: 0, totalR: 0 }));
  for (const review of reviews) {
    const row = rows.find(r => r.name === review.grade);
    if (!row) continue;
    row.reviewed++;
    const vote = ratings.get(review.key);
    if (vote) {
      row.rated++;
      if (vote === "accurate") row.accurate++;
    }
    const p = review.tradeId && byId.get(review.tradeId);
    if (!p || !review.planned || p.strategy || p.source !== review.source || p.instrument !== review.instrument ||
        p.side !== review.side || p.stop0 !== review.stop || (p.want ?? p.entry) !== review.entry ||
        p.state !== "done" || !p.filledAt || !p.closedAt || p.filledAt * 1000 <= review.at ||
        p.closedAt < p.filledAt || p.r == null || !Number.isFinite(p.r)) continue;
    row.closed++;
    if (p.r > 0) row.wins++;
    row.totalR += p.r;
  }
  return rows;
}
export type Report = { coaches: string[]; rows: ReturnType<typeof results>; automatic: boolean; ready: boolean; limit: number; used: number; model: string };
