import { expect, it } from "vitest";
import { waitingPlans, stopRisk, waitingSetId } from "../client/src/lib/waiting-plans";
import { homePosition } from "../client/src/lib/home-position";
import { priceRange } from "../client/src/lib/price-range";

const entry = {key:"a", price:100, mark:110, tradeId:"t", groupId:"a", pending:true, side:"long", market:"BTC", source:"Propr", size:1};
const lower = {...entry, price:96, key:"b", groupId:"b", size:3};
const stop = {...entry, key:"sl", kind:"stop", price:95, pending:false, tradeId:undefined};
const tp = {...stop, key:"tp", kind:"target", price:120};
it("keeps all rungs with their exits and uses the nearest gap but weighted box", () => {
  const {plans, unmatched} = waitingPlans([lower,stop,entry,tp,{...stop,key:"sl2",groupId:"b",size:3}]);
  expect(unmatched).toEqual([]);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({price:100,stop:95,target:120});
  expect(homePosition(plans[0],true)?.entry).toBe(97);
  expect(stopRisk(plans[0])).toBe(8);
  expect(priceRange({mark:110,entry:100},false,[96,100])?.entries).toEqual([0,4/14]);
  expect(waitingPlans([lower,entry].map(e => ({...e,mark:95}))).plans[0].price).toBe(96);
});
it("does not borrow a bracket by market, conflict, side or a live position's parent", () => {
  const other = {...entry,key:"c",tradeId:"other"};
  const {plans,unmatched} = waitingPlans([entry,other,stop,{...tp,parent:"position"}, {...entry,key:"short",side:"short"}]);
  expect(plans).toHaveLength(3);
  expect(unmatched).toHaveLength(2);
  expect(plans.every(p => p.stop == null && p.target == null)).toBe(true);
});
it("keeps manual venue groups intact and untagged entries independent", () => {
  const manual = {...entry,tradeId:undefined};
  const {plans} = waitingPlans([manual,stop,tp,{...manual,key:"x",groupId:undefined}]);
  expect(plans).toHaveLength(2);
  expect(stopRisk(plans[0])).toBe(5);
  expect(stopRisk(plans[1])).toBeNull();
});
it("uses remaining size, side and multiplier and flags incomplete or split protection", () => {
  expect(stopRisk({...entry,side:"short",stop:105,size:2,multiplier:50})).toBe(500);
  expect(stopRisk({...entry,stop:102})).toBe(-2);
  expect(stopRisk({...entry,stop:100})).toBe(0);
  expect(stopRisk({...entry,stop:95,exits:[{...stop,size:.5}]})).toBeNull();
  // Two stops for more than the position, or for less: which part each guards is not known.
  expect(stopRisk({...entry,stop:95,exits:[stop,{...stop,price:90}]})).toBeNull();
  expect(stopRisk({...entry,stop:95,exits:[{...stop,size:.4},{...stop,size:.4,price:90}]})).toBeNull();
  // Trades sharing a position, a stop each: never the nearest stop for all of it.
  expect(stopRisk({...entry,price:3000,stop:2900,exits:[{...stop,price:2900,size:.4},{...stop,price:2850,size:.6}]})).toBeCloseTo(130);
  expect(stopRisk({...entry,side:"short",price:100,size:3,multiplier:2,exits:[{...stop,price:110,size:1},{...stop,price:105,size:2}]})).toBeCloseTo(40);
  // A stop that closes the whole position names no size.
  expect(stopRisk({...entry,size:2,stop:95,exits:[{...stop,size:null}]})).toBe(10);
});
it("uses the journal ladder within one account and never groups blank IDs", () => {
  const rung = (key:string, account:string, id:string) => ({
    ...entry, key, groupId:undefined, tradeId:waitingSetId(account,id), stop:95,
  });
  const {plans} = waitingPlans([rung("1","a","zone"),rung("2","a","zone"),rung("3","b","zone"),rung("4","a",""),rung("5","a","")]);
  expect(plans.map(p => p.entries.length)).toEqual([2,1,1,1]);
  expect(stopRisk(plans[0])).toBe(10);
});
