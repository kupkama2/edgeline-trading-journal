/**
 * The small formatters the pages share, in one place.
 *
 * Each used to be copied into the file that needed it, and the copies had
 * begun to disagree: one stripped the status code from an error and another
 * did not, one took a fraction where its neighbour took a percent. Money and
 * R have always lived in shared/metrics; these are the rest.
 */
import { MINUS } from "@shared/metrics";

/**
 * What a failed request said, without the transport around it: the server
 * answers `400: {"message":"…"}`, and only the message is for a person.
 */
export function said(err: unknown): string {
  const raw = String((err as any)?.message ?? err ?? "").replace(/^\d{3}:\s*/, "");
  try {
    const body = JSON.parse(raw);
    if (body && typeof body.message === "string") return body.message;
  } catch {
    /* not JSON: the text is the message */
  }
  return raw;
}

/** A percent, signed, from a figure already in percent: 12.345 → "+12.3%". Blank for a figure that is missing. */
export function fmtPct(n: number | null | undefined, digits = 1, blank = "—"): string {
  if (n == null || !Number.isFinite(n)) return blank;
  const body = Math.abs(n).toFixed(digits);
  // A move too small to show at this precision is a plain zero, not "−0.0%".
  return Number(body) === 0 ? `${body}%` : `${n > 0 ? "+" : MINUS}${body}%`;
}

/** The same from a fraction: 0.12345 → "+12.3%". */
export const fmtPctOf = (x: number | null | undefined, digits = 1, blank = "—") => fmtPct(x == null ? x : x * 100, digits, blank);

/** A span of time in the words a sentence wants: "36 hours", "5 days". */
export function fmtWindow(ms: number): string {
  const hours = Math.round(ms / (60 * 60 * 1000));
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${Math.round(hours / 24)} days`;
}
