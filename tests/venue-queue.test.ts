import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every question the stand-in venue was asked, in order: the coin of a candle read, else the type. */
const asked: string[] = [];
/** A venue in trouble: its own answer to one question, or nothing for the usual one. */
let trouble: ((coin: string, signal: AbortSignal) => Promise<Response> | undefined) | null = null;
vi.mock("undici", async (real) => ({
  ...(await real<typeof import("undici")>()),
  fetch: async (_url: string, init: { body: string; signal: AbortSignal }) => {
    const q = JSON.parse(init.body);
    asked.push(q.req?.coin ?? q.type);
    const bad = trouble?.(q.req?.coin ?? q.type, init.signal);
    if (bad) return bad;
    const t = Math.floor(Date.now() / 900e3) * 900e3;
    return new Response(JSON.stringify(q.req ? [{ t, T: t + 899_999, s: q.req.coin, i: "15m", o: "1", h: "1", l: "1", c: "1", v: "1", n: 1 }] : {}), { status: 200 });
  },
}));

/*
 * A minute here holds 1,000: 450 for charts nobody has opened, 650 for what is read beside the chart, 900 for the chart,
 * all of it for the rest. What has waited its time (30 s beside a chart, two minutes for the rest) may have 800.
 * A chart's 600 bars weigh 30, a wallet's state 2.
 */
const SPAN = 600 * 900e3;
type Venue = typeof import("../server/hyperliquid");
type Bars = typeof import("../server/bar-store");
type Turns = typeof import("../server/read-turn");
let hl: Venue, bars: Bars, Turn: Turns["Turn"];
const settle = () => vi.advanceTimersByTimeAsync(20);
const chart = (coin: string, turn: InstanceType<Turns["Turn"]>) => hl.readHlCandles(coin, "15m", Date.now() - SPAN, Date.now(), 1200, turn);
/** A series read through the store the charts share, as the terminal's route does. */
const series = (coin: string, turn?: InstanceType<Turns["Turn"]>) =>
  bars.liveBars(coin, "15m", Date.now() - SPAN, Date.now(), 1200, (a, b, _late, max, t) => hl.readHlCandles(coin, "15m", a, b, max, t), { turn });

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubEnv("HL_WEIGHT_PER_MIN", "1000");
  vi.stubEnv("HL_RETRY_WAITS", "2000,6000");
  vi.resetModules();
  hl = await import("../server/hyperliquid");
  bars = await import("../server/bar-store");
  ({ Turn } = await import("../server/read-turn"));
  asked.length = 0;
  trouble = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("whose read the venue's minute goes to", () => {
  it("answers an order-side read at once while reads beside the chart wait for a full budget", async () => {
    for (let i = 0; i < 40; i++) void chart(`B${i}`, new Turn("beside"));
    await settle();
    // 21 of 30 weight each is all the 650 holds; the others wait.
    expect(asked).toHaveLength(21);
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
    await settle();
    expect(asked.slice(21)).toEqual(["clearinghouseState", "frontendOpenOrders"]);
  });

  it("keeps the last of the minute from the charts on screen too, and gives it to an order-side read", async () => {
    for (let i = 0; i < 40; i++) void chart(`C${i}`, new Turn("chart"));
    await settle();
    expect(asked).toHaveLength(30);
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await settle();
    expect(asked.at(-1)).toBe("clearinghouseState");
  });

  it("gives an order-side read the first room when the whole minute is spent", async () => {
    for (let i = 0; i < 50; i++) {
      void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
      await vi.advanceTimersByTimeAsync(100);
    }
    for (let i = 0; i < 5; i++) void chart(`B${i}`, new Turn("beside"));
    void chart("C", new Turn("chart"));
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await settle();
    expect(asked).toHaveLength(50);
    // The first question rolls off the minute 55 s from now: that is all the order-side read waits, and it goes alone.
    await vi.advanceTimersByTimeAsync(55_050);
    expect(asked.slice(50)).toEqual(["clearinghouseState"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked[51]).toBe("C");
    expect(asked).toHaveLength(57);
  });

  it("reads the chart on screen while those beside it wait, and those in the end", async () => {
    for (let i = 0; i < 30; i++) void chart(`B${i}`, new Turn("beside"));
    void chart("C", new Turn("chart"));
    await settle();
    expect(asked).toHaveLength(22);
    expect(asked.at(-1)).toBe("C");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(asked).toHaveLength(31);
  });

  it("leaves room for the market on screen when charts nobody opened have had their share", async () => {
    for (let i = 0; i < 30; i++) void chart(`A${i}`, new Turn("ahead"));
    await settle();
    expect(asked).toHaveLength(15);
    for (const tf of ["5m", "1h", "4h", "1d"]) void chart(tf, new Turn("beside"));
    await settle();
    expect(asked.slice(15)).toEqual(["5m", "1h", "4h", "1d"]);
  });

  it("keeps room for a chart opened now, however much has grown old waiting", async () => {
    for (let i = 0; i < 200; i++) void chart(`A${i}`, new Turn("ahead"));
    // Three minutes on they all may go as far as a waiting read can, and still take every bit of it.
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 30_000);
    expect(asked.length).toBeLessThan(100);
    void chart("C", new Turn("chart"));
    await settle();
    expect(asked.at(-1)).toBe("C");
  });

  it("moves a read up at once when someone more urgent comes to wait for it", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    const ahead = series("SOL", new Turn("beside"));
    const rules = series("ETH", new Turn("beside"));
    await settle();
    expect(asked).toHaveLength(21);
    const opened = series("SOL", new Turn("chart"));
    const settling = series("ETH");
    await settle();
    // One read each, shared by both who asked.
    expect(asked.slice(21)).toEqual(["SOL", "ETH"]);
    for (const r of await Promise.all([ahead, opened, rules, settling])) expect(r!.candles).toHaveLength(1);
  });

  it("does not spend anything on a market already left, and reads it for whoever comes back", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    let left = false;
    const first = series("SOL", new Turn("beside", () => left)).catch((e) => e);
    await settle();
    left = true;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await first).toMatchObject({ status: 499 });
    expect(asked).not.toContain("SOL");
    expect((await series("SOL", new Turn("chart")))!.candles).toHaveLength(1);
  });

  it("still reads it when one of two has left", async () => {
    for (let i = 0; i < 25; i++) void chart(`B${i}`, new Turn("beside"));
    let left = false;
    void series("SOL", new Turn("beside", () => left)).catch(() => {});
    const stayed = series("SOL", new Turn("beside", () => false));
    left = true;
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await stayed)!.candles).toHaveLength(1);
  });

  it("finishes the read behind an answer already sent", async () => {
    await series("SOL", new Turn("chart"));
    await vi.advanceTimersByTimeAsync(70_000);
    for (let i = 0; i < 30; i++) void chart(`B${i}`, new Turn("beside"));
    await settle();
    asked.length = 0;
    // Over a minute old: drawn from what is held, topped up behind it though the page has gone.
    const r = await bars.liveBars("SOL", "15m", Date.now() - SPAN + 900e3, Date.now(), 1200, (a, b, _l, max, t) => hl.readHlCandles("SOL", "15m", a, b, max, t), { staleOk: true, turn: new Turn("chart", () => true) });
    expect(r!.candles).toHaveLength(1);
    await settle();
    expect(asked).toEqual(["SOL"]);
  });

  it("reads what waits beside a chart in the end, though charts keep the minute full", async () => {
    // Several people stepping through markets: the charts on screen alone take more than what is read beside them may fill.
    let on = true;
    const at: { t: number; coin: string }[] = [];
    trouble = (coin) => void at.push({ t: Date.now(), coin }) as undefined;
    void (async () => {
      for (let i = 0; on; i++) {
        void chart(`C${i}`, new Turn("chart"));
        await new Promise((r) => setTimeout(r, 2_400));
      }
    })();
    await vi.advanceTimersByTimeAsync(60_000);
    void chart("HISTORY", new Turn("beside"));
    for (let i = 0; i < 40; i++) void chart("LATER", new Turn("ahead"));
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(asked).toContain("HISTORY");
    expect(asked).toContain("LATER");
    // However long they waited, room stays for a chart opened now and for the orders: none of them went with more than 26 read in its minute, 800 in all.
    expect(Math.max(...at.map(({ t, coin }, i) => (/^C/.test(coin) ? 0 : at.slice(0, i + 1).filter((x) => x.t > t - 60_000).length)))).toBe(26);
    asked.length = 0;
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["clearinghouseState"]);
    on = false;
  });

  it("gives what is read beside a chart more of the minute after 30 seconds, though none of it has rolled off", async () => {
    for (let i = 0; i < 35; i++) void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
    await settle();
    void chart("B", new Turn("beside"));
    void chart("A", new Turn("ahead"));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(asked).toHaveLength(35);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(asked.slice(35)).toEqual(["B"]);
  });

  describe("a read nobody looks at", () => {
    /** 700 of the minute gone, so what is read beside a chart waits; a run may take 800. */
    const busy = async () => {
      for (let i = 0; i < 35; i++) void hl.hlInfo({ type: "frontendOpenOrders", user: "0x" });
      await settle();
      asked.length = 0;
    };

    it("lets what somebody waits for go first, and then takes its turn", async () => {
      await busy();
      void chart("B", new Turn("beside"));
      void chart("RUN", new Turn("late", undefined, true));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(asked).toEqual(["B", "RUN"]);
    });

    it("goes at once when nobody waits: not for charts nobody opened, nor for a page that has left", async () => {
      await busy();
      void chart("A", new Turn("ahead"));
      void chart("GONE", new Turn("beside", () => true)).catch(() => {});
      let left = false;
      void chart("LEFT", new Turn("beside", () => left)).catch(() => {});
      await settle();
      left = true;
      void chart("RUN", new Turn("late", undefined, true));
      await settle();
      expect(asked).toEqual(["RUN"]);
    });

    it("waits a minute at most, however much is waited for", async () => {
      let on = true;
      void (async () => {
        while (on) {
          void chart("C", new Turn("chart"));
          await new Promise((r) => setTimeout(r, 1_000));
        }
      })();
      // Charts take 900 a minute and more of them wait all the time.
      await vi.advanceTimersByTimeAsync(40_000);
      asked.length = 0;
      void hl.hlInfo({ type: "clearinghouseState", user: "0x" }, 12_000, { lane: new Turn("now", undefined, true) });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(asked).not.toContain("clearinghouseState");
      await vi.advanceTimersByTimeAsync(1_500);
      expect(asked).toContain("clearinghouseState");
      on = false;
    });

    it("stops standing back as soon as somebody asks for it too", async () => {
      await busy();
      void chart("B", new Turn("beside"));
      const run = new Turn("late", undefined, true);
      void chart("RUN", run);
      await settle();
      run.join(new Turn("beside", undefined, true));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(asked).toEqual([]);
      run.join(new Turn("beside"));
      // Moved up by the clock after that: somebody still waits for it.
      run.join(new Turn("late", undefined, true));
      await vi.advanceTimersByTimeAsync(300);
      expect(asked).toEqual(["RUN"]);
    });
  });

  it("asks again when the venue refuses a chart, and holds no order-side read up meanwhile", async () => {
    let refusals = 2;
    trouble = (coin) => (coin === "SOL" && refusals-- > 0 ? Promise.resolve(new Response("", { status: 429 })) : undefined);
    const opened = series("SOL", new Turn("chart"));
    await settle();
    void hl.hlInfo({ type: "clearinghouseState", user: "0x" });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["SOL", "clearinghouseState"]);
    await vi.advanceTimersByTimeAsync(9_000);
    expect((await opened)!.candles).toHaveLength(1);
    expect(asked.filter((a) => a === "SOL")).toHaveLength(3);
    // Refused for good: said so, and the next ask starts afresh.
    refusals = 3;
    trouble = (coin) => (coin === "ETH" && refusals-- > 0 ? Promise.resolve(new Response("", { status: 429 })) : undefined);
    const refused = series("ETH", new Turn("chart")).catch((e) => e);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(await refused).toMatchObject({ status: 429 });
    expect((await series("ETH", new Turn("chart")))!.candles).toHaveLength(1);
  });

  it("does not ask a refused read again once whoever wanted it has left", async () => {
    let left = false;
    trouble = () => Promise.resolve(new Response("", { status: 429 }));
    const read = series("SOL", new Turn("chart", () => left)).catch((e) => e);
    await settle();
    left = true;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(await read).toMatchObject({ status: 499 });
    expect(asked).toHaveLength(1);
  });

  it("gives up on a venue that never answers, and the next ask is a new read", async () => {
    trouble = (_coin, signal) => new Promise((_ok, no) => signal.addEventListener("abort", () => no(new Error("no answer"))));
    const first = series("SOL", new Turn("chart")).catch((e) => e);
    const settling = series("SOL").catch((e) => e);
    await vi.advanceTimersByTimeAsync(12_100);
    trouble = null;
    expect(await first).toBeInstanceOf(Error);
    await settling;
    expect((await series("SOL", new Turn("chart")))!.candles).toHaveLength(1);
  });

  it("answers nearly every chart of a hundred markets stepped through without a pause, and leaves nothing waiting", async () => {
    let open = 0;
    const done: string[] = [];
    for (let i = 0; i < 100; i++) {
      let left = false;
      const ask = (name: string, lane: "chart" | "beside") => {
        open++;
        void series(name, new Turn(lane, () => left)).then(() => lane === "chart" && done.push(name), () => {}).finally(() => open--);
      };
      ask(`M${i}`, "chart");
      for (const tf of ["5m", "1h", "4h", "1d"]) ask(`M${i} ${tf}`, "beside");
      await vi.advanceTimersByTimeAsync(3_000);
      left = true;
    }
    // Three seconds each. The few that miss are in the first minute, when what is read beside them has had its share.
    expect(done.length).toBeGreaterThan(90);
    expect(done.slice(-70)).toEqual(Array.from({ length: 70 }, (_, i) => `M${i + 30}`));
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(open).toBe(0);
  });
});
