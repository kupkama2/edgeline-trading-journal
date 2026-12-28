import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChallengeRange } from "../client/src/components/challenge-range";
import { challengeEnds } from "@shared/propr-live";

beforeEach(() => void vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

const text = (size: number, total: number, day: number | null) =>
  renderToStaticMarkup(createElement(ChallengeRange, { size, total, day })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

it("counts each distance from where the account is now", () => {
  expect(challengeEnds(10_000, 100, 40)).toEqual({
    fail: { at: -600, room: 700 },
    // Midnight's closed balance was 10,060: 3% of it, below it.
    daily: { at: 60 - 301.8, room: 100 - (60 - 301.8) },
    pass: { at: 1000, room: 900 },
  });
});

it("says how far it is to the daily drawdown, to failing and to passing", () => {
  expect(text(10_000, 100, 40)).toBe("$342 to daily drawdown $700 to fail $900 to pass");
});

it("leaves the daily drawdown out where failing in all comes first, or the day is not known", () => {
  expect(challengeEnds(10_000, -400, 0).daily).toBeNull();
  expect(text(10_000, -400, 0)).toBe("$200 to fail $1,400 to pass");
  expect(text(10_000, 100, null)).toBe("$700 to fail $900 to pass");
});

it("stays on the bar and at zero past either end", () => {
  expect(challengeEnds(10_000, -700, -700).fail.room).toBe(0);
  expect(challengeEnds(10_000, 1200, 0).pass.room).toBe(0);
  const lefts = (total: number) => Array.from(renderToStaticMarkup(createElement(ChallengeRange, { size: 10_000, total, day: 0 })).matchAll(/left:([-\d.]+)%/g), (m) => Number(m[1]));
  for (const x of [...lefts(-900), ...lefts(5000)]) expect(x >= 0 && x <= 100).toBe(true);
});

it("draws the daily drawdown, the start and the account in their places between fail and pass", () => {
  const html = renderToStaticMarkup(createElement(ChallengeRange, { size: 10_000, total: 100, day: 40 }));
  const marks = Array.from(html.matchAll(/<span class="absolute[^"]*"[^>]*style="left:([\d.]+)%"/g), (m) => Number(m[1]));
  expect(marks.map((v) => Math.round(v * 100) / 100)).toEqual([22.39, 37.5, 43.75]);
});
