import { feedMs } from "@shared/call-sheet-desk";

/** The hourly scan is late only past this: one run missed is ordinary. */
const LATE_MS = 2.5 * 3_600_000;

/** Whether the coaches' posts are being read: by the hourly scan, or by the intake as posts arrive. Either will do. */
export function readingLate(meta: Record<string, unknown> | undefined, now: number): boolean {
  const feed = meta?.feed as { lastRunAt?: string | number } | undefined;
  const intake = meta?.intake as { updatedAt?: string | number } | undefined;
  const read = [feed?.lastRunAt, intake?.updatedAt].map((x) => (x == null ? NaN : feedMs(x))).filter((x) => Number.isFinite(x) && x > 0);
  return !read.length || now - Math.max(...read) > LATE_MS;
}
