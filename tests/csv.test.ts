import { describe, expect, it } from "vitest";
import {
  mapHeaders,
  parseTradeCsv,
  splitCsvLine,
  tradesToCsv,
} from "../shared/csv";
import { trade } from "./helpers";

describe("splitCsvLine", () => {
  it("honours quoted commas and doubled quotes", () => {
    expect(splitCsvLine('a,"b,c","say ""hi""",d')).toEqual(["a", "b,c", 'say "hi"', "d"]);
  });
});

describe("mapHeaders", () => {
  it("reads a TradingView-style header", () => {
    const map = mapHeaders(
      "Symbol,Side,Qty,Avg Fill Price,Close Price,Stop Loss,Take Profit,Time,Closing Time,Comment".split(","),
    );
    expect(Object.values(map).sort()).toEqual([
      "direction", "entryPrice", "entryTime", "exitPrice",
      "exitTime", "initialStop", "initialTarget", "notes", "size", "symbol",
    ]);
  });

  it("maps each field at most once, and the column that says entry beats a bare one", () => {
    const map = mapHeaders(["Time", "Entry Time", "Symbol"]);
    const fields = Object.values(map);
    expect(fields.filter((f) => f === "entryTime")).toHaveLength(1);
    expect(map[1]).toBe("entryTime");
  });
});

describe("parseTradeCsv", () => {
  const TV = [
    "Symbol,Side,Qty,Avg Fill Price,Close Price,Stop Loss,Take Profit,Time,Closing Time,Comment",
    'MNQU6,Buy,2,29307.75,29359.00,29266.50,29359.00,2026-08-06 09:30:00,2026-08-06 10:15:00,"good, clean retest"',
    "ESU6,Sell,1,7790.75,7785.00,7796.50,7785.00,2026-08-06 10:18:56,2026-08-06 11:02:00,",
    "JUNK,,,,,,,,,",
  ].join("\n");

  it("imports the good rows and names why the bad one was skipped", () => {
    const r = parseTradeCsv(TV);
    expect(r.rows).toHaveLength(2);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0].line).toBe(4);
    expect(r.missingFields).toEqual([]);
    const [mnq] = r.rows;
    expect(mnq.symbol).toBe("MNQU6");
    expect(mnq.direction).toBe("long");
    expect(mnq.initialStop).toBe(29266.5);
    expect(mnq.notes).toBe("good, clean retest");
  });

  it("reads naive timestamps as LOCAL time, not UTC", () => {
    const r = parseTradeCsv(TV);
    // Whatever the zone, 09:30 written by the trader must stay 09:30 on their clock.
    expect(new Date(r.rows[0].entryTime).getHours()).toBe(9);
    expect(new Date(r.rows[0].entryTime).getMinutes()).toBe(30);
  });

  it("survives a minimal file and reports what the import will lack", () => {
    const r = parseTradeCsv("ticker,action,amount,price\nBTCUSDT,SELL,0.5,65109.4");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].direction).toBe("short");
    expect(r.missingFields).toContain("initialStop");
    expect(r.missingFields).toContain("entryTime");
  });
});

describe("tradesToCsv", () => {
  it("writes derived metrics out so spreadsheets never re-derive R", () => {
    const csv = tradesToCsv([trade()], [], []);
    const [header, row] = csv.split("\n");
    const cols = header.split(",");
    const vals = splitCsvLine(row);
    const get = (name: string) => vals[cols.indexOf(name)];
    expect(get("actualR")).toBe("2");
    expect(get("riskDollars")).toBe("10");
    expect(get("status")).toBe("closed");
  });

  it("uses the LOCAL clock for the convenience date/time columns", () => {
    const entry = new Date(2026, 7, 6, 9, 30); // 09:30 local, whatever the zone
    const csv = tradesToCsv([trade({ entryTime: entry.toISOString() })], [], []);
    const [header, row] = csv.split("\n");
    const cols = header.split(",");
    const vals = splitCsvLine(row);
    expect(vals[cols.indexOf("date")]).toBe("2026-08-06");
    expect(vals[cols.indexOf("time")]).toBe("09:30");
  });

  it("quotes freehand text so notes with commas survive a round trip", () => {
    const csv = tradesToCsv([trade({ notes: 'went "late", again' })], [], []);
    const back = splitCsvLine(csv.split("\n")[1]);
    expect(back).toContain('went "late", again');
  });
});

describe("what an import used to get wrong", () => {
  const H = "Symbol,Side,Qty,Price,Exit Price";

  it("joins a day column and a clock column, whichever way round", () => {
    for (const [head, cells] of [
      ["Date,Time", "2026-08-06,09:35"],
      ["Time,Date", "09:35,2026-08-06"],
      ["Trade Date,Time", "2026-08-06,2026-08-06 09:35:00"],
    ]) {
      const r = parseTradeCsv(`${head},${H}\n${cells},NQ,Buy,1,100,101`);
      expect(new Date(r.rows[0].entryTime).toString()).toBe(new Date(2026, 7, 6, 9, 35).toString());
    }
  });

  it("reads our own export back as the trades it was", () => {
    const t = trade({ symbol: "BTC", size: 5000, sizeUnit: "quote", pointValue: 1, entryTime: "2026-08-05T19:30:51.000Z", exitTime: "2026-08-05T20:30:00.000Z", exitPrice: 101, status: "closed", notes: "first line\nsecond, line\n\nand \"a third\"" });
    const [r] = parseTradeCsv(tradesToCsv([{ ...t, mistakeTagIds: [] } as any], [])).rows;
    expect(r).toMatchObject({ size: 5000, sizeUnit: "quote", pointValue: 1, entryTime: "2026-08-05T19:30:51.000Z", exitTime: "2026-08-05T20:30:00.000Z", notes: "first line\nsecond, line\n\nand \"a third\"" });
  });

  it("reads decimal commas, and one stray quote does not swallow the file", () => {
    const r = parseTradeCsv(`${H},Notes\nBTC,Buy,"0,5","79.582,3",,"never closed\nETH,Sell,"1,234.5",2000,1990,x`);
    expect(r.rows.map((x) => [x.symbol, x.size, x.entryPrice])).toEqual([["BTC", 0.5, 79582.3], ["ETH", 1234.5, 2000]]);
  });
});
