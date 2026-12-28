import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Made-up coach and coin; Telegram is stood in for.
let fails = false;
const calls: { method: string; body: any }[] = [];
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (url: string, init: any) => {
    if (url.includes("/file/bot")) return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]));
    if (fails) throw new Error("no answer");
    const method = url.split("/").pop()!;
    calls.push({ method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: method === "getFile" ? { file_path: "photos/a.png" } : { message_id: calls.length } }));
  },
}));

describe.skipIf(!process.env.DATABASE_URL)("a coach's post sent to the Telegram bot", () => {
  let bot: typeof import("../server/telegram-bot");
  let m: typeof import("../server/handed-post");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  const chat = { id: 7 };
  const answer = { author: "Ann", coach: "x-ann", clock: null, day: null, update: false, trades: [{ entryHigh: null, condition: null, instrument: "ABC", side: "long", status: "open", entry: 50.25, stop: 48.5, target: null, words: "in" }] };
  const sent = (method = "sendMessage") => calls.filter((c) => c.method === method).map((c) => c.body);
  const buttons = () => sent().at(-1).reply_markup?.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const tap = (data: string) => bot.handleUpdate({ callback_query: { id: "1", data, message: { chat, message_id: 5, text: "card" } } });
  beforeEach(async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "tok");
    vi.stubEnv("TELEGRAM_CHAT_ID", "7");
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    vi.resetModules();
    calls.length = 0;
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    await store.set("meta", "sources", JSON.stringify({ sources: { "x-ann": { name: "Ann" } } }), new Date().toISOString());
    m = await import("../server/handed-post");
    bot = await import("../server/telegram-bot");
    vi.spyOn(m.reader, "ask").mockResolvedValue(answer);
  });
  afterAll(() => vi.unstubAllEnvs());

  it("reads a screenshot, shows the trade, and keeps it on the press alone, once", async () => {
    await bot.handleUpdate({ message: { chat, photo: [{ file_id: "s" }, { file_id: "big" }], caption: "Ann" } });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent("getFile")).toEqual([{ file_id: "big" }]);
    expect(sent()[0].text).toBe("▲ Ann · ABC long · in\nEntry 50.25 · stop 48.5 · no target\nNo time shown, taken as now");
    expect(await store.list("trades")).toHaveLength(0);
    const save = buttons()[0].callback_data;
    await Promise.all([tap(save), tap(save)]);
    expect(await store.list("trades")).toHaveLength(1);
    expect(sent("editMessageText").map((b) => b.text)).toEqual(["card\n\nSaved."]);
  });
  it("asks about the plan, and drops what is dropped", async () => {
    await store.set("trades", "p1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "planned", entry: 49, stop: 47, postedAt: "2026-03-02T10:00:00Z" }), new Date().toISOString());
    await bot.handleUpdate({ message: { chat, text: "ABC longed from 50.25, sl 48.5" } });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(buttons().map((b) => b.text)).toEqual(["✔ Save: into that plan", "✔ Save as another trade", "✖ Drop"]);
    await tap(buttons()[2].callback_data);
    expect(JSON.parse((await store.get("trades", "p1"))!.body).status).toBe("planned");
    expect(sent("editMessageText").at(-1).text).toMatch(/Dropped/);
    await tap("hs:000000000000");
    expect(sent("editMessageText").at(-1).text).toMatch(/gone/);
  });
  it("still keeps a trade the waiting plan does not fit", async () => {
    await store.set("trades", "p1", JSON.stringify({ source: "x-ann", instrument: "ABC", side: "long", status: "planned", entry: 45, stop: 43, target: 50, postedAt: "2026-03-02T10:00:00Z" }), new Date().toISOString());
    await bot.handleUpdate({ message: { chat, text: "ABC longed from 50.25, sl 48.5" } });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].text).toMatch(/Already here: long waiting at 45/);
    expect(buttons().map((b) => b.text)).toEqual(["✔ Save as another trade", "✖ Drop"]);
    await tap(buttons()[0].callback_data);
    expect(sent("editMessageText").at(-1).text).toMatch(/Saved/);
    expect(await store.list("trades")).toHaveLength(2);
  });
  it("gives no Save without a coach, and reads nothing from another chat", async () => {
    vi.mocked(m.reader.ask).mockResolvedValue({ ...answer, coach: null });
    await bot.handleUpdate({ message: { chat: { id: 8 }, text: "ABC longed from 50.25, sl 48.5" } });
    await bot.handleUpdate({ message: { chat, text: "ABC longed from 50.25, sl 48.5" } });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ text: expect.stringMatching(/Whose post/) });
    expect(sent()[0].reply_markup).toBeUndefined();
    expect(m.reader.ask).toHaveBeenCalledTimes(1);
  });
  it("does not end the server when Telegram answers nothing", async () => {
    const lost: unknown[] = [];
    const on = (e: unknown) => lost.push(e);
    process.on("unhandledRejection", on);
    fails = true;
    await bot.handleUpdate({ message: { chat, text: "ABC longed from 50.25, sl 48.5" } });
    await new Promise((r) => setTimeout(r, 300));
    fails = false;
    process.off("unhandledRejection", on);
    expect(lost).toEqual([]);
  });
  it("takes a forwarded post's own time, and shows its day", async () => {
    await bot.handleUpdate({ message: { chat, text: "ABC longed from 50.25, sl 48.5", forward_origin: { date: Date.parse("2026-03-02T13:39:00Z") / 1000 } } });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].text).toMatch(/Posted 2026-03-02 14:39/);
  });
  it("leaves the bot's own words alone", () => {
    expect(["positions", "trade BTC", "chart 1000PEPE", "BTC", "how are you today", "/performance last 7 days", "history last 10"].map(bot.isPost)).toEqual([false, false, false, false, false, false, false]);
    expect(bot.isPost("Abc\n-in this one\n-from 50.25, stop 48.5")).toBe(true);
  });
});
