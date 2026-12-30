import type { CalendarEvent } from "@shared/calendar";

export interface CalendarView {
  events: CalendarEvent[];
  status: {
    fetchedAt: string | null;
    macro: { error: string | null };
    earnings: { error: string | null };
  };
}

/** A failed source retains its previous events. An empty response after a
 * restart can also mean the first refresh has not happened yet. */
export function calendarWarning(data: CalendarView | undefined, failed: boolean) {
  if (failed) return data?.events.length ? "Calendar refresh failed. Showing saved events." : "Calendar unavailable.";
  if (!data) return null;
  const { macro, earnings, fetchedAt } = data.status;
  if (macro.error && earnings.error) return "Calendar feeds unavailable. Events may be missing.";
  if (macro.error) return "Macro events may be missing.";
  if (earnings.error) return "Earnings may be missing.";
  if (!fetchedAt && !data.events.length) return "Waiting for the first calendar update.";
  return null;
}
