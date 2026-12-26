import { afterEach, expect, it, vi } from "vitest";
import { comparison, marketTab, readViews, workspace } from "../client/src/lib/view-presets";
import { lastTab, readMarketTabs } from "../client/src/lib/market-tabs";

const btc = { symbol:"BTCUSDT", feed:"binance", interval:"15m" };
const config = {active:btc, tabs:[btc], indicators:{band:true, ma:false}};
afterEach(() => vi.unstubAllGlobals());

it("allows only chart state through workspace restore", () => {
  expect(workspace.parse({...config, active:{...btc, size:2}, confirm:true, order:{}})).toEqual(config);
  expect(marketTab.safeParse({...btc, interval:"0h"}).success).toBe(false);
  expect(marketTab.safeParse({...btc, feed:"unknown"}).success).toBe(false);
  expect(workspace.safeParse({...config, tabs:Array(13).fill(btc)}).success).toBe(false);
});

it("restores the last tab for the right feed, skipping corrupt entries", () => {
  const values: Record<string,string> = {
    book:JSON.stringify([{...btc,feed:"sheet"}, null, btc]),
    "book.active":"binance/BTCUSDT",
    views:JSON.stringify([{name:"a",value:config},{name:"b",value:{}}]),
  };
  vi.stubGlobal("localStorage", {getItem:(key:string) => values[key]});
  expect(lastTab("book",readMarketTabs("book"))).toEqual(btc);
  expect(readViews("views", workspace)).toEqual([{name:"a",value:config}]);
  expect(lastTab("other",readMarketTabs("book"))).toBeUndefined();
});

it("accepts old session tabs and survives unavailable storage", () => {
  vi.stubGlobal("localStorage",{getItem:()=>null});
  vi.stubGlobal("sessionStorage",{getItem:()=>JSON.stringify([btc])});
  expect(readMarketTabs("old")).toEqual([btc]);
  vi.stubGlobal("localStorage",{getItem:()=>{throw new Error("blocked");}});
  expect(readViews("views",workspace)).toEqual([]);
  expect(readMarketTabs("old")).toEqual([]);
});

it("round-trips an ordered comparison without saving scan settings", () => {
  const view = {tf:"1D",span:"7d",filter:"fast",sector:null,portfolio:null,universe:"all",search:"eth",coins:["ETH","xyz:TSLA"]};
  expect(comparison.parse({...view, refresh:true, riskDollars:50})).toEqual(view);
  expect(comparison.safeParse({...view, coins:["invalid/symbol"]}).success).toBe(false);
});
