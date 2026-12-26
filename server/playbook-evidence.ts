import { z } from "zod";
import type { CoachSource } from "@shared/call-sheet-view";
import type { Check } from "@shared/playbook-review";

export type Lesson = { title: string; path: string; version: number; passages: string[] };
type Row = { id: string; version: number; body: string };
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const str = (v: unknown) => typeof v === "string" ? v : "";
const compact = (s: string) => s.replace(/\s+/g," ").trim();

// A market or a nickname alone must never transfer a lesson to a different coach.
export function lessons(rows: Row[], source: string, roster: Record<string, CoachSource>, setup: string) {
  const aliases = (id: string) => [id, roster[id]?.name, roster[id]?.short].map(x => norm(str(x))).filter(Boolean);
  const names = new Set(aliases(source));
  for (const id of Object.keys(roster)) if (id !== source) for (const other of aliases(id)) names.delete(other);
  const terms = [...new Set(norm(setup).split(" ").filter(t => t.length > 2 && !/^\d+$/.test(t)))].slice(0, 60);
  const score = (text: string) => terms.reduce((n, t) => n + Number(text.toLowerCase().includes(t)), 0);
  const found: (Lesson & { rank: number })[] = [];
  for (const row of rows) {
    if (row.id === "LLM_CONTEXT") continue;
    try {
      const file = JSON.parse(row.body);
      const path = str(file.path);
      const folder = path.replaceAll("\\", "/").match(/(?:^|\/)coaches\/([^/]+)\//i)?.[1];
      const coach = str(file.coach).trim() || folder || "";
      if (!names.has(norm(coach)) || !str(file.text).trim()) continue;
      const title = str(file.title) || row.id;
      const passages = str(file.text).split(/\n\s*\n/).flatMap(p => compact(p).match(/.{1,1200}/g) ?? []);
      const ranked = passages.map((text, i) => ({ text, i, n: score(text) }))
        .sort((a,b) => b.n - a.n || a.i - b.i).slice(0, 6);
      const rank = score([title,file.topics,file.instruments].join(" ")) * 2 + (ranked[0]?.n ?? 0)
        + (/playbook/i.test(path + title) ? 5 : file.type === "topic" ? 3 : 0);
      // The best passages that fit, whole, in the order the file has them.
      let room = 3600;
      const kept = ranked.filter(p => (room -= p.text.length) >= 0).sort((a,b) => a.i-b.i).map(p => p.text);
      found.push({ title, path, version: row.version, rank, passages: kept });
    } catch { /* An unreadable file supplies no evidence. */ }
  }
  return found.sort((a,b) => b.rank - a.rank || a.path.localeCompare(b.path)).slice(0, 4);
}

const RULE_MIN = 12, FIELD_MAX = 400;
const check = z.object({
  document: z.number().int().nonnegative(),
  rule: z.string().trim().min(RULE_MIN).max(FIELD_MAX),
  evidence: z.string().trim().max(FIELD_MAX),
  explanation: z.string().trim().min(1).transform(s => s.slice(0, FIELD_MAX)),
  verdict: z.enum(["match","conflict","unknown"]),
});

/**
 * Only the server assigns filenames and grades. Reject fabricated citations: a rule must stand in one passage
 * of the file, and evidence in one thing the coach said. A check that fails is dropped, the others stay.
 */
export function verifyChecks(raw: string, said: string[], docs: Lesson[]): Check[] {
  const seen = new Set<string>();
  const checks: Check[] = [];
  const words = said.map(compact);
  for (const one of z.object({ checks: z.array(z.unknown()) }).parse(JSON.parse(raw)).checks) {
    const read = check.safeParse(one);
    if (!read.success) continue;
    const x = read.data;
    const doc = docs[x.document];
    const rule = compact(x.rule), evidence = compact(x.evidence);
    if (!doc || !doc.passages.some(p => p.includes(rule)) || seen.has(norm(rule))) continue;
    if (evidence && !words.some(w => w.includes(evidence))) continue;
    if (x.verdict !== "unknown" && evidence.length < 5) continue;
    seen.add(norm(rule));
    checks.push({ source: doc.title, path: doc.path, version: doc.version, rule, evidence,
      explanation: x.explanation, verdict: x.verdict });
    if (checks.length === 5) break;
  }
  return checks;
}
