import React, { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ReadStatus } from "../client/src/components/terminal/read-status";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

type Read = ComponentProps<typeof ReadStatus>["query"];
function status(overrides: Partial<Read>) {
  const query: Read = { data: undefined, dataUpdatedAt: 0, isFetching: false, isError: false, isPaused: false, refetch: vi.fn(), ...overrides };
  return renderToStaticMarkup(createElement(ReadStatus, { label: "Venue book", query }));
}

it("distinguishes initial loading from a confirmed empty book without flashing on refresh", () => {
  expect(status({ isFetching: true })).toContain("loading");
  expect(status({ data: [], isFetching: true })).toBe("");
  expect(status({ data: [] })).toBe("");
});

it("marks stale readings and offers retry only when connected", () => {
  const old = { data: [], dataUpdatedAt: 1700000000000 };
  expect(status({ isError: true })).not.toContain("last read");
  expect(status({ ...old, isError: true })).toMatch(/unavailable.*last read.*Retry/);
  expect(status({ ...old, isPaused: true })).toMatch(/offline.*last read/);
  expect(status({ ...old, isPaused: true, isError: true })).not.toContain("Retry");
});
