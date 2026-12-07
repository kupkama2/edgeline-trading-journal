import { beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_COOLDOWN_MS, PC_COOLDOWN_MS, copyStatus, fireCopyTask, firePcTask, resetCopyCooldown, resetPcCooldown } from "../server/call-sheet-refresh";

// A made-up task id and token: nothing here is real.
const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_01TESTTESTTESTTESTTEST/fire";
const ENV = { CALL_SHEET_COPY_URL: URL_OK, CALL_SHEET_COPY_TOKEN: "sk-ant-oat01-test-token-abcdefghij" } as NodeJS.ProcessEnv;
const ok = () => vi.fn(async () => new Response(JSON.stringify({ type: "routine_fire", claude_code_session_url: "https://claude.ai/code/session_X" }), { status: 200 }));

describe("Refresh now: starting the copy task", () => {
  beforeEach(() => resetCopyCooldown());

  it("is off until both the fire URL and the token are set, and only for Anthropic's fire endpoint", async () => {
    expect(copyStatus({} as NodeJS.ProcessEnv).configured).toBe(false);
    expect(copyStatus(ENV).configured).toBe(true);
    const evil = { ...ENV, CALL_SHEET_COPY_URL: "https://example.com/v1/claude_code/routines/trig_01TESTTESTTESTTESTTEST/fire" } as NodeJS.ProcessEnv;
    expect(copyStatus(evil).configured).toBe(false);
    const f = ok();
    await expect(fireCopyTask({ env: evil, fetchImpl: f as never })).rejects.toMatchObject({ status: 503 });
    expect(f).not.toHaveBeenCalled();
  });

  it("posts to the fire URL with the token and the API headers, and returns the run's address", async () => {
    const f = ok();
    const r = await fireCopyTask({ env: ENV, fetchImpl: f as never, now: 1_000_000 });
    expect(r.sessionUrl).toBe("https://claude.ai/code/session_X");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL_OK);
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer sk-ant-oat01-test-token-abcdefghij");
    expect(h["anthropic-version"]).toBe("2023-06-01");
    expect(h["anthropic-beta"]).toMatch(/^experimental-cc-routine-/);
  });

  it("turns away a second press within the cool-down without calling out, then allows it", async () => {
    const f = ok();
    await fireCopyTask({ env: ENV, fetchImpl: f as never, now: 1_000_000 });
    await expect(fireCopyTask({ env: ENV, fetchImpl: f as never, now: 1_000_000 + 60_000 })).rejects.toMatchObject({ status: 429 });
    expect(f).toHaveBeenCalledTimes(1);
    await fireCopyTask({ env: ENV, fetchImpl: f as never, now: 1_000_000 + COPY_COOLDOWN_MS + 1 });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("says plainly why a start failed, and a failed start does not count toward the cool-down", async () => {
    const refused = vi.fn(async () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error" } }), { status: 401 }));
    await expect(fireCopyTask({ env: ENV, fetchImpl: refused as never })).rejects.toThrow(/token was refused/);
    const down = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    await expect(fireCopyTask({ env: ENV, fetchImpl: down as never })).rejects.toMatchObject({ status: 502 });
    const f = ok();
    await fireCopyTask({ env: ENV, fetchImpl: f as never });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("starting the reader's PC on a video", () => {
  const PC = { CALL_SHEET_PC_URL: "https://api.anthropic.com/v1/claude_code/routines/trig_0123456789abcdef/fire", CALL_SHEET_PC_TOKEN: "t".repeat(40) } as unknown as NodeJS.ProcessEnv;
  it("says so when it is not set up, starts it when it is, and lets a second press ride on the first", async () => {
    resetPcCooldown();
    expect(await firePcTask({ env: {} as NodeJS.ProcessEnv })).toEqual({ started: false, reason: "not set up" });
    let calls = 0;
    const ok = async () => (calls++, new Response("{}", { status: 200 }));
    expect(await firePcTask({ env: PC, fetchImpl: ok as never, now: 1_000 })).toEqual({ started: true });
    expect(await firePcTask({ env: PC, fetchImpl: ok as never, now: 2_000 })).toEqual({ started: true });
    expect(calls).toBe(1);
    expect(await firePcTask({ env: PC, fetchImpl: ok as never, now: 1_000 + PC_COOLDOWN_MS + 1 })).toEqual({ started: true });
    expect(calls).toBe(2);
    resetPcCooldown();
    const refused = async () => new Response("{}", { status: 401 });
    expect(await firePcTask({ env: PC, fetchImpl: refused as never })).toEqual({ started: false, reason: "token refused" });
  });
});
