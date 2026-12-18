import { afterEach, describe, expect, it } from "vitest";
import { costly, dailyCalls, dailyCap, dailyLimitMessage, overDailyCap, overDailyLimit, spend, utcDay } from "../server/llm";

/** The day's ceiling on model calls for one account. */
describe("the daily count of model calls", () => {
  it("lets the cap through and refuses the call after it, without counting the refusal", () => {
    const calls = new Map<number, { day: string; n: number }>();
    for (let i = 0; i < 3; i++) expect(overDailyCap(calls, 1, "2026-03-04", 3)).toBe(false);
    expect(overDailyCap(calls, 1, "2026-03-04", 3)).toBe(true);
    expect(overDailyCap(calls, 1, "2026-03-04", 3)).toBe(true);
    expect(calls.get(1)).toEqual({ day: "2026-03-04", n: 3 });
    // Another account has its own day.
    expect(overDailyCap(calls, 2, "2026-03-04", 3)).toBe(false);
    // A cap of nothing is no calls at all.
    expect(overDailyCap(calls, 3, "2026-03-04", 0)).toBe(true);
  });

  it("asks without counting", () => {
    const calls = new Map<number, { day: string; n: number }>();
    expect(overDailyCap(calls, 1, "2026-03-04", 1, true)).toBe(false);
    expect(calls.size).toBe(0);
    overDailyCap(calls, 1, "2026-03-04", 1);
    expect(overDailyCap(calls, 1, "2026-03-04", 1, true)).toBe(true);
  });

  it("starts again on the next UTC day", () => {
    const calls = new Map<number, { day: string; n: number }>();
    overDailyCap(calls, 1, "2026-03-04", 1);
    expect(overDailyCap(calls, 1, "2026-03-04", 1)).toBe(true);
    expect(overDailyCap(calls, 1, "2026-03-05", 1)).toBe(false);
    expect(calls.get(1)).toEqual({ day: "2026-03-05", n: 1 });
    expect(utcDay(Date.UTC(2026, 2, 4, 23, 59, 59))).toBe("2026-03-04");
    expect(utcDay(Date.UTC(2026, 2, 5, 0, 0, 0))).toBe("2026-03-05");
  });

  it("does not keep yesterday's accounts once the map has grown", () => {
    const calls = new Map<number, { day: string; n: number }>();
    for (let id = 1; id <= 600; id++) overDailyCap(calls, id, "2026-03-04", 5);
    expect(calls.size).toBe(600);
    overDailyCap(calls, 9001, "2026-03-05", 5);
    expect(Array.from(calls.keys())).toEqual([9001]);
  });

  it("reads the cap from LLM_DAILY_CALLS, and falls back to 200", () => {
    expect(dailyCap({})).toBe(200);
    expect(dailyCap({ LLM_DAILY_CALLS: "50" })).toBe(50);
    expect(dailyCap({ LLM_DAILY_CALLS: "0" })).toBe(0);
    expect(dailyCap({ LLM_DAILY_CALLS: "" })).toBe(200);
    expect(dailyCap({ LLM_DAILY_CALLS: "plenty" })).toBe(200);
    expect(dailyCap({ LLM_DAILY_CALLS: "-3" })).toBe(200);
  });

  it("says it is the day's limit and when the next day starts", () => {
    expect(dailyLimitMessage(Date.UTC(2026, 2, 4, 18, 30))).toBe("The daily limit of AI reads for this account has been reached. It resets at 00:00 UTC, in about 6 hours.");
    expect(dailyLimitMessage(Date.UTC(2026, 2, 4, 23, 40))).toMatch(/in about 1 hour\.$/);
  });
});

describe("the limiter on a request", () => {
  const before = process.env.LLM_DAILY_CALLS;
  afterEach(() => {
    if (before == null) delete process.env.LLM_DAILY_CALLS;
    else process.env.LLM_DAILY_CALLS = before;
    dailyCalls.clear();
    spend.clear();
  });
  const answer = () => {
    const out: { status?: number; body?: any } = {};
    const res = { status: (s: number) => ((out.status = s), res), json: (b: any) => ((out.body = b), res) };
    return { out, res };
  };

  it("answers 429 with the day's message once a member is over, and never counts the owner", () => {
    process.env.LLM_DAILY_CALLS = "2";
    const member = { userId: 7, account: { isOwner: false } };
    const owner = { userId: 1, account: { isOwner: true } };
    expect(costly(member, answer().res)).toBe(false);
    // A look that does not count.
    expect(costly(member, answer().res, { peek: true })).toBe(false);
    expect(costly(member, answer().res)).toBe(false);
    const third = answer();
    expect(costly(member, third.res)).toBe(true);
    expect(third.out.status).toBe(429);
    expect(third.out.body.message).toMatch(/daily limit.*resets at 00:00 UTC/);
    expect(costly(member, answer().res, { peek: true })).toBe(true);
    // The background reads ask the same counter.
    expect(overDailyLimit(member)).toBe(true);
    for (let i = 0; i < 5; i++) expect(costly(owner, answer().res)).toBe(false);
    expect(dailyCalls.has(1)).toBe(false);
  });
});
