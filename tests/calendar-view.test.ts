import { expect, it } from "vitest";
import { calendarWarning, type CalendarView } from "../client/src/lib/calendar-view";

const empty: CalendarView = {
  events: [],
  status: { fetchedAt: "2026-01-02T10:00:00Z", macro: { error: null }, earnings: { error: null } },
};

it("only shows a clean empty state after a successful calendar read", () => {
  expect(calendarWarning(undefined, true)).toMatch(/unavailable/);
  expect(calendarWarning({ ...empty, status: { ...empty.status, fetchedAt: null } }, false)).toMatch(/first calendar/);
  expect(calendarWarning(empty, false)).toBeNull();
});

it("warns about the missing feed while keeping events from the other source", () => {
  const events = [{ id: "sample" }] as CalendarView["events"];
  const view = { ...empty, events, status: { ...empty.status, macro: { error: "timeout" } } };
  expect(calendarWarning(view, false)).toMatch(/Macro/);
  expect(calendarWarning(view, true)).toMatch(/saved events/);
  expect(calendarWarning({ ...view, status: { ...view.status, earnings: { error: "timeout" } } }, false)).toMatch(/feeds/);
});
