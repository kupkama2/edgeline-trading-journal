import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveTrade, ProprLive } from "../shared/propr-live";
import { historyText, lasted, ordersText, performanceText, positionsText, tradeText, tradesNamed } from "../shared/propr-told";

// Made-up coaches, coins and prices.
const NOW = Date.parse("2026-03-02T10:00:00Z");
const H = 3_600_000;
const names = { "coach-a": { name: "Ann <A&B>" }, "coach-b": { name: "Ben" } };
const trade = (x: Partial<LiveTrade> = {}): LiveTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 100 }, leverage: 2, at: NOW - 3 * H, posted: NOW - 3 * H, plan: { entry: 100, stop: 95 }, state: "open", stop: 95, fill: 100.1, positionId: "p1", filledAt: NOW - 2 * H - 60_000, took: [], sends: [], n: 0, ...x });
const short = (x: Partial<LiveTrade> = {}) => trade({ id: "t2", source: "coach-b", instrument: "XYZ", ticket: { coin: "xyz:XYZ", side: "short", entry: 50, stop: 55, target: null, size: 10, risk: 50 }, stop: 55, state: "resting", fill: undefined, filledAt: undefined, positionId: undefined, ...x });
const ended = (id: string, pnl: number, ago: number, x: Partial<LiveTrade> = {}) => trade({ id, state: "done", pnl, closedAt: NOW - ago, filledAt: NOW - ago - H, how: "stop or target", positionId: `p-${id}`, ...x });
const doc = (x: Partial<ProprLive> = {}): ProprLive => ({ on: true, account: "acc", size: 25_000, from: 0, trades: [], decisions: [], day: 40, total: 312.5, positions: [{ id: "p1", coin: "ABC", side: "long", mark: 102, pnl: 40, qty: 20 }], ...x });

describe("the Propr account in words", () => {
  it("lists what is on with its money and R, what was opened by hand, and how old the figures are", () => {
    const d = doc({ trades: [trade(), short()], positions: [...doc().positions!, { id: "p9", coin: "QQQ", side: "short", mark: 1, pnl: -5, qty: 1 }] });
    expect(positionsText(d, names, NOW - 10_000, NOW)).toBe(
      ["<b>Propr $25,312.50</b>", "Today +$40.00 · in all +$313", "", "▲ <b>ABC</b> +$40.00 · +0.4R · Ann &lt;A&amp;B&gt;", "▼ <b>QQQ</b> −$5.00 · by hand", "", "Open +$35.00 · at risk $100.00", "1 order waiting"].join("\n"),
    );
    expect(positionsText(d, names, NOW - 300_000, NOW)).toContain("⚠️ Last read 5m ago");
    expect(positionsText(doc({ on: false, halted: "loss limit", positions: [] }), names, 0, NOW)).toMatch(/Switched off: loss limit[\s\S]*not read since[\s\S]*Nothing open\./);
  });
  it("says of a trade what its state calls for", () => {
    const d = doc({ trades: [trade()] });
    expect(tradeText(d, trade({ soft: { tf: "4h", price: 96, hard: 95 } }), names, NOW).split("\n")).toEqual(["<b>▲ ABC long</b> · Ann &lt;A&amp;B&gt;", "<b>+$40.00 · +0.4R</b>", "Fill 100.1 · now 102", "stop 95 · target 115", "At risk $100.00", "Out on a 4h close below 96", "On for 2h 1m"]);
    expect(tradeText(d, short(), names, NOW, 49).split("\n")).toEqual(["<b>▼ XYZ short</b> · Ben", "Waiting at 50 · 2.0% away", "stop 55", "Risk $50.00"]);
    expect(tradeText(d, ended("e", -50, H), names, NOW).split("\n")).toEqual(["<b>▲ ABC long</b> · Ann &lt;A&amp;B&gt;", "<b>−$50.00 · −0.5R</b>", "Fill 100.1", "stop 95 · target 115", "2 Mar, 09:00, on for 1h", "Stopped"]);
    // Under the news of it, what the news says is not said again.
    expect(tradeText(null, ended("e", 50, H), names, NOW, undefined, "Propr: ABC long target hit, $50.00").split("\n").slice(0, 3)).toEqual(["<b>Propr: ABC long target hit, $50.00</b>", "Ann &lt;A&amp;B&gt; · +0.5R", "Fill 100.1"]);
  });
  it("lists orders nearest first, then the calls not sent", () => {
    const far = short({ id: "t3", instrument: "FAR", ticket: { ...short().ticket, coin: "FAR", entry: 10 } });
    const text = ordersText(doc({ trades: [far, short()], waiting: [{ id: "w", source: "coach-a", instrument: "DEF", side: "long", entry: 3, cond: "4h close above <3>" }, { id: "v", source: "coach-a", instrument: "GHI", side: "long", entry: 4, off: 0.12 }] }), names, { "xyz:XYZ": 49, FAR: 5 }, NOW, NOW);
    expect(text).toBe(["<b>Propr orders</b>", "", "▼ <b>XYZ</b> 50 · 2.0% away · Ben", "▼ <b>FAR</b> 10 · 100.0% away · Ben", "", "<b>Not sent yet</b>", "▲ DEF 3 · 4h close above &lt;3&gt;", "▲ GHI 4 · 12.0% away"].join("\n"));
  });
  it("adds the results up in all, by coach and against the challenge's limits", () => {
    const d = doc({ day: -50, trades: [ended("a", 200, H), ended("b", -100, 2 * H), ended("c", 50, 9 * 24 * H, { source: "coach-b" }), trade({ id: "never", state: "done", filledAt: undefined, closedAt: NOW, pnl: 0 })] });
    const text = performanceText(d, names, NOW, NOW);
    expect(text).toContain("Target +$313 of $2,500.00\nRoom today $700.00 · in all $1,500.00");
    expect(text).toContain("Closed +$150 · +1.5R · 3 trades\n7 days +$100 · +1.0R · 2 trades\nWon 67% · average win +1.3R · loss −1.0R");
    expect(text).toContain("<b>By coach</b>\nAnn &lt;A&amp;B&gt; +$100 · +1.0R · 2 trades\nBen +$50.00 · +0.5R · 1 trade");
    expect(historyText(d, names).split("\n").slice(2).map((l) => l.split(" ")[2])).toEqual(["+$200", "−$100", "+$50.00"]);
    expect(performanceText(doc(), names, NOW, NOW)).toContain("Nothing closed yet.");
  });
  it("finds a trade by its market: the running ones, else the last that ended", () => {
    const d = doc({ trades: [ended("a", 1, 2 * H), ended("b", 1, H), short()] });
    expect(tradesNamed(d, "abc").map((t) => t.id)).toEqual(["b"]);
    expect(tradesNamed(d, "xyz").map((t) => t.id)).toEqual(["t2"]);
    expect(tradesNamed(d, "nope")).toEqual([]);
    expect([lasted(59 * 60_000), lasted(3 * H + 20 * 60_000), lasted(50 * H)]).toEqual(["59m", "3h 20m", "2d 2h"]);
  });
});

describe("the chat asked about Propr", () => {
  const calls: { method: string; body: any }[] = [];
  let live: ProprLive | null;
  let candlesDown = false;
  let refuse: string | null = null;
  let bot: typeof import("../server/telegram-bot");
  let told: typeof import("../server/propr-told");
  beforeEach(async () => {
    calls.length = 0;
    candlesDown = false;
    refuse = null;
    live = doc({ trades: [trade(), short(), ended("a", 200, H), ended("b", -100, 2 * H)] });
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "7");
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("undici", async (orig) => ({
      ...(await orig<typeof import("undici")>()),
      fetch: async (url: string, init: any) => {
        const method = url.split("/").pop()!;
        const body = typeof init.body === "string" ? JSON.parse(init.body) : Object.fromEntries(init.body.entries());
        calls.push({ method, body });
        if (method === refuse) return new Response("{}", { status: 400 });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }));
      },
    }));
    vi.doMock("../server/propr-live", () => ({ readLive: async () => live, proprReadAt: () => Date.now() }));
    vi.doMock("../server/hl-trade", () => ({ hlMarket: async (coin: string) => ({ coin, szDecimals: 2 }) }));
    vi.doMock("../server/hyperliquid", async (orig) => ({
      ...(await orig<typeof import("../server/hyperliquid")>()),
      fetchAllMids: async () => ({}),
      readHlCandles: async (_c: string, _tf: string, from: number) => {
        if (candlesDown) throw new Error("down");
        return { candles: Array.from({ length: 140 }, (_, i) => ({ t: from + i * 900_000, o: 100, h: 103, l: 99, c: 101 })), coveredTo: 0, source: "api" };
      },
    }));
    const storage = await import("../server/storage");
    vi.spyOn(storage.callSheetStore, "get").mockResolvedValue({ body: JSON.stringify({ sources: names }) } as never);
    vi.spyOn(storage.accounts, "owner").mockResolvedValue(null as never);
    bot = await import("../server/telegram-bot");
    told = await import("../server/propr-told");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const m of ["undici", "../server/propr-live", "../server/hl-trade", "../server/hyperliquid"]) vi.doUnmock(m);
    vi.resetModules();
  });
  const write = (text: string, chat = "7") => bot.handleUpdate({ message: { chat: { id: chat }, text } });
  const tap = (data: string, chat = "7") => bot.handleUpdate({ callback_query: { id: "1", data, message: { chat: { id: chat }, message_id: 3 } } });
  const buttons = (body: any) => (typeof body.reply_markup === "string" ? JSON.parse(body.reply_markup) : body.reply_markup).inline_keyboard.flat();

  it("answers /propr with a button for each trade, and the button with its chart and details", async () => {
    await write("/propr@SomeBot");
    expect(calls[0].body).toMatchObject({ chat_id: "7", parse_mode: "HTML" });
    expect(calls[0].body.text).toContain("<b>ABC</b> +$40.00");
    const b = buttons(calls[0].body);
    expect(b.map((x: any) => x.text)).toEqual(["📈 ABC", "Positions", "Orders", "Performance"]);
    expect(b.every((x: any) => Buffer.byteLength(x.callback_data) <= 64)).toBe(true);
    calls.length = 0;
    await tap(b[0].callback_data);
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery", "sendPhoto"]);
    expect(calls[1].body.caption).toContain("Fill 100.1 · now 102");
    expect(calls[1].body.photo.size).toBeGreaterThan(1000);
  });
  it("sends the details without a chart when there is none, or Telegram will not take it", async () => {
    candlesDown = true;
    await write("abc");
    expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
    expect(calls[0].body.text).toContain("Fill 100.1");
    candlesDown = false;
    refuse = "sendPhoto";
    calls.length = 0;
    await write("trade ABC");
    expect(calls.map((c) => c.method)).toEqual(["sendPhoto", "sendMessage"]);
  });
  it("answers the other commands and buttons, and a word it does not know", async () => {
    for (const [ask, says] of [["/orders", "Propr orders"], ["/performance", "By coach"], ["/history", "last closed"]] as const) {
      calls.length = 0;
      await write(ask);
      expect(calls).toHaveLength(1);
      expect(calls[0].body.text ?? calls[0].body.caption).toContain(says);
    }
    calls.length = 0;
    await tap("pf");
    expect(calls[1].method).toBe("sendPhoto");
    await write("zzz");
    expect(calls.at(-1)!.body.text).toBe("No trade on ZZZ.");
    await write("how is it going?");
    expect(calls.at(-1)!.body.text).toContain("/performance");
    live = null;
    await write("/propr");
    expect(calls.at(-1)!.body.text).toBe("No Propr account is set up.");
  });
  it("tells nothing to another chat", async () => {
    for (const x of ["/propr", "/orders", "/performance", "/history", "abc", "hello"]) await write(x, "8");
    for (const x of ["pp", "po", "pf", "ph", `pt:${told.tradeKey(trade())}`]) await tap(x, "8");
    expect(calls).toEqual([]);
  });
  it("sends news at once in words, then puts the chart into the same message", async () => {
    told.tellPropr("ABC long filled at 100, stop 95", trade());
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]).toMatchObject({ method: "sendMessage", body: { text: "Propr: ABC long filled at 100, stop 95" } });
    expect(calls[1].method).toBe("editMessageMedia");
    expect(calls[1].body.message_id).toBe("55");
    expect(JSON.parse(calls[1].body.media)).toMatchObject({ type: "photo", media: "attach://photo", parse_mode: "HTML" });
    expect(calls[1].body.photo.size).toBeGreaterThan(1000);
  });
  it("leaves the words alone when there is no chart, and for news that is of no trade", async () => {
    candlesDown = true;
    told.tellPropr("ABC long closed", trade());
    told.tellPropr("switched off");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.map((c) => c.method)).toEqual(["sendMessage", "sendMessage"]);
  });
});
