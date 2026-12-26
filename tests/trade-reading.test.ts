import { expect, it } from "vitest";
import { recentResults, tradeReading } from "../shared/trade-reading";
import { withOwn } from "../shared/call-sheet-trades";

const base = { id:"x", source:"pierre", instrument:"TEST", status:"planned", side:"long", entry:100, stop:90, target:120 };
it("distinguishes complete levels, missing prices and inferred prices irrespective of tier", () => {
  expect(tradeReading(base).label).toBe("Levels complete");
  expect(tradeReading({...base, source:"other", note:"stop inferred", target:null}).label).toBe("Inferred stop · Missing target");
  expect(tradeReading({...base, entry:null, ladders:[101,99], target:null, targets:[105,115]}).label).toBe("Levels complete");
});
it("shows the recorded trigger separately from the rule and its default timeframe", () => {
  const t = {...base, trigger:"reclaim trend", triggerPrice:100, triggerDir:"above", inferred:["trigger"]};
  expect(tradeReading(t)).toMatchObject({label:"Inferred condition", fallback:true, check:expect.stringContaining("1h above its 200 EMA")});
  expect(tradeReading({...t, trigger:"4h reclaim trend"}).fallback).toBe(false);
  expect(tradeReading({...t, triggerDir:"below"}).check).toBeNull();
});
it("credits user changes separately", () => {
  expect(tradeReading(withOwn({...base, inferred:["stop","target"], own:{stop:95}})).label).toBe("Inferred target · Your stop");
});
it("orders by settlement time and excludes pending, cancelled and unrelated records", () => {
  const t = {...base, status:"win", closedAt:"2026-03-01T10:00Z"};
  expect(recentResults([t,base,{...t,source:"y"},{...t,status:"cancelled"},{...t,id:"b",status:"be",closedAt:"2026-03-01T13:00Z"}],"pierre").map(r=>r.id)).toEqual(["b","x"]);
});
