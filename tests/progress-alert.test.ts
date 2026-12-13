import { beforeEach, describe, expect, it, vi } from "vitest";

const told: string[] = [];
vi.mock("../server/telegram", () => ({ tellOwner: async (_u: number, text: string) => (told.push(text), true) }));

const { alertProgress, reached, resetProgressAlerts } = await import("../server/progress-alert");

const long = { tradeId: 1, coin: "BTC", long: true, entry: 100, initialStop: 90, target: 130 };
const short = { tradeId: 2, coin: "ETH", long: false, entry: 100, initialStop: 110, target: 80 };

function fakeStore(logged: { tradeId: number; action: string }[] = []) {
  const rows = [...logged];
  return {
    rows,
    terminalActionsFor: async (id: number, prefix: string) => rows.filter((r) => r.tradeId === id && r.action.startsWith(prefix)).map((r) => r.action),
    logTerminal: async (r: any) => void rows.push({ tradeId: r.tradeId, action: r.action }),
  } as any;
}

describe("reached", () => {
  it("measures 1R from the initial stop and 90% of the way to the target", () => {
    expect(reached(long, 109)).toEqual([]);
    expect(reached(long, 110)).toEqual(["1r"]);
    expect(reached(long, 127)).toEqual(["1r", "tp90"]);
    expect(reached(short, 90)).toEqual(["1r"]);
    expect(reached(short, 82)).toEqual(["1r", "tp90"]);
    expect(reached(short, 105)).toEqual([]);
  });
  it("tells 90% to target before 1R when the target is close", () => {
    expect(reached({ ...long, target: 105 }, 104.6)).toEqual(["tp90"]);
  });
  it("skips what it cannot measure", () => {
    expect(reached({ ...long, initialStop: null, target: null }, 200)).toEqual([]);
  });
});

describe("alertProgress", () => {
  beforeEach(() => {
    told.length = 0;
    resetProgressAlerts();
  });

  it("tells each milestone once", async () => {
    const s = fakeStore();
    await alertProgress(s, "hl", 1, [long], { BTC: 111 });
    await alertProgress(s, "hl", 1, [long], { BTC: 112 });
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("BTC long at 1R");
    await alertProgress(s, "hl", 1, [long], { BTC: 128 });
    expect(told).toHaveLength(2);
    expect(told[1]).toContain("90% to target 130");
    await alertProgress(s, "hl", 1, [long], { BTC: 129 });
    expect(told).toHaveLength(2);
  });

  it("does not tell again after a restart", async () => {
    const s = fakeStore([{ tradeId: 1, action: "progress-1r" }]);
    await alertProgress(s, "hl", 1, [long], { BTC: 111 });
    expect(told).toEqual([]);
  });

  it("tells nothing it could not write down, and tells it once the log is back", async () => {
    const s = fakeStore();
    const write = s.logTerminal;
    s.logTerminal = async () => {
      throw new Error("database down");
    };
    await alertProgress(s, "hl", 1, [long], { BTC: 111 });
    expect(told).toEqual([]);
    s.logTerminal = write;
    await alertProgress(s, "hl", 1, [long], { BTC: 111 });
    await alertProgress(s, "hl", 1, [long], { BTC: 111 });
    expect(told).toHaveLength(1);
  });

  it("says nothing without a price", async () => {
    await alertProgress(fakeStore(), "hl", 1, [long], {});
    expect(told).toEqual([]);
  });
});
