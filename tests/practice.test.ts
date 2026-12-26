import { expect, it } from "vitest";
import { practiceMark, practicePlan, practiceStart, practiceStep, practiceTouch, weeklyFocus } from "../client/src/lib/practice";
import type { Trade } from "../shared/schema";

const setup = {entryPrice:100,initialStop:99,initialTarget:103,direction:"long"} as const;
const plan = practicePlan(setup)!;
const bar = {t:100,o:100,l:99.5,h:101,c:100.5};
it("starts at the fill candle close only with reliable levels and later bars", () => {
  const bars = [bar,{...bar,t:200,h:110}];
  expect(practiceStart(bars,105,plan)).toBe(0);
  expect(practiceStart(bars,90,plan)).toBe(-1);
  expect(practiceStart(bars,201,plan)).toBe(-1);
  expect(practiceStart([{...bar,l:98},bars[1]],105,plan)).toBe(-1);
  expect(practicePlan({...setup,initialStop:101})).toBeNull();
  expect(practicePlan({...setup,initialTarget:null})).toBeNull();
});
it("resolves long and short touches without inventing a sequence inside a bar", () => {
  expect(practiceTouch(plan,bar)).toBeNull();
  expect(practiceTouch(plan,{...bar,l:98})?.price).toBe(99);
  expect(practiceTouch(plan,{...bar,l:98,h:104})?.price).toBeNull();
  const short = practicePlan({...setup,direction:"short",initialStop:102,initialTarget:98})!;
  expect(practiceTouch(short,{...bar,l:97})?.price).toBe(98);
  expect(practiceTouch(short,{...bar,h:104})?.price).toBe(102);
});
it("requires repeated personal grades and ignores paper, open and stopped-out exit grades", () => {
  const miss = {status:"closed",exitGrade:"early"} as Trade;
  const rows = [miss,miss,miss,{...miss,exitGrade:"late"}];
  expect(weeklyFocus([...rows,{...miss,paper:true},{...miss,status:"open"},{...miss,exitReason:"stop"}])).toBeNull();
  // Five graded, two of them the same miss: no habit yet.
  expect(weeklyFocus([miss,miss,{...miss,exitGrade:"late"},{...miss,exitGrade:"perfect"},{...miss,exitGrade:"perfect"}])).toBeNull();
  expect(weeklyFocus([...rows,miss])).toMatchObject({axis:"exit",count:4,graded:5});
});
it("scores both sides at the level touched, else at the close", () => {
  const short = practicePlan({...setup,direction:"short",initialStop:102,initialTarget:96})!;
  expect(practiceMark(plan,bar).score).toBeCloseTo(0.5);
  expect(practiceMark(short,{...bar,c:99}).score).toBeCloseTo(0.5);
  expect(practiceMark(short,{...bar,h:103}).score).toBeCloseTo(-1);
  expect(practiceMark(short,{...bar,l:95}).score).toBeCloseTo(2);
  expect(practiceMark(plan,{...bar,l:98,h:104}).score).toBeNull();
});
it("goes ten bars on, but never past the one that ends the trade or the last there is", () => {
  const calm = Array.from({length:20},(_,i) => ({...bar,t:i}));
  expect(practiceStep(plan,calm,2,10)).toBe(12);
  expect(practiceStep(plan,calm,15,10)).toBe(19);
  expect(practiceStep(plan,calm.map((b,i) => i === 5 ? {...b,l:98} : b),2,10)).toBe(5);
});
