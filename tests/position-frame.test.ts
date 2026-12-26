import { expect, it } from "vitest";
import { openingInterval, openingRange, positionScale } from "../client/src/lib/position-frame";

const plan = { entry:100, stop:99, target:110 };
it("gives a stop breathing room on either side while keeping visible candle extremes", () => {
  const long = positionScale(99.5,101,plan,false);
  expect(long.minValue).toBeLessThan(99);
  expect(long.maxValue).toBe(101);
  expect(positionScale(99.5,101,plan,true).maxValue).toBe(110);
  const short = positionScale(99,100,{entry:100,stop:101,target:98},false);
  expect(short.maxValue).toBeGreaterThan(101);
  expect(short.minValue).toBe(98);
  expect(positionScale(98,102,{entry:100,stop:100,target:110},false)).toEqual({minValue:98,maxValue:102});
  expect(positionScale(95,102,{entry:100,stop:101,target:103},false).minValue).toBe(95);
});
it("uses the fill age and stop width, including a tight pending order", () => {
  const hour = 3600000;
  expect(openingInterval(null,{entry:100,stop:100.4})).toBe("5m");
  expect(openingInterval(null,{entry:100,stop:95})).toBe("1h");
  expect(openingInterval(0,plan,10*hour)).toBe("15m");
  expect(openingInterval(0,plan,30*hour)).toBe("1h");
  expect(openingInterval(0,plan,72*hour)).toBe("4h");
  expect(openingInterval(0,plan,300*hour)).toBe("1d");
});
it("frames fewer bars on a phone and drops old spikes without losing a recent fill", () => {
  const bars = Array.from({length:200},(_,t) => ({t,h:100.2,l:99.8}));
  expect(openingRange(bars,350,plan,null,19)).toEqual({from:178,to:219});
  expect(openingRange(bars,1400,plan,null,19)).toEqual({from:136,to:219});
  bars[160].h = 120;
  expect(openingRange(bars,1400,plan,null,19).from).toBe(161);
  expect(openingRange(bars,1400,plan,150,19).from).toBeLessThan(150);
});
