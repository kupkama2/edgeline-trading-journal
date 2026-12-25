import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A message to the owner survives a dropped connection; what Telegram answered is never asked again. */
const answers: (() => Promise<Response>)[] = [];
let calls = 0;
vi.mock("undici", async (orig) => ({
  ...(await orig<typeof import("undici")>()),
  fetch: async () => {
    calls++;
    return (answers.shift() ?? (async () => new Response("{}")))();
  },
}));

const dropped = (code: string) => async (): Promise<Response> => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
};

describe("sending to Telegram", () => {
  let send: (text: string) => Promise<boolean>;
  beforeEach(async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "1");
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    ({ sendTelegram: send } = await import("../server/telegram"));
    vi.useFakeTimers();
    answers.length = 0;
    calls = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const sent = async () => {
    const p = send("Stopped out");
    await vi.advanceTimersByTimeAsync(10_000);
    return p;
  };

  it("tries again when the connection failed", async () => {
    answers.push(dropped("ETIMEDOUT"), dropped("ECONNRESET"));
    expect(await sent()).toBe(true);
    expect(calls).toBe(3);
  });
  it("gives up after a few tries, inside the time one send had before", async () => {
    answers.push(...Array.from({ length: 9 }, () => dropped("ETIMEDOUT")));
    const from = Date.now();
    let took = Infinity;
    const p = send("x").then((ok) => ((took = Date.now() - from), ok));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toBe(false);
    expect(calls).toBe(4);
    expect(took).toBeLessThanOrEqual(8_000);
  });
  it("does not send again what Telegram refused", async () => {
    answers.push(async () => new Response("Too Many Requests", { status: 429 }));
    expect(await sent()).toBe(false);
    expect(calls).toBe(1);
  });
});
