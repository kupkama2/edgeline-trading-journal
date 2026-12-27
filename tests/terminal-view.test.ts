import { expect, it } from "vitest";
import { drawingAlerts, type RuleView } from "../client/src/lib/terminal-rules";
import { shortcutList } from "../client/src/lib/chart-keys";
import { workspace } from "../client/src/lib/view-presets";

it("matches active alerts by market and drawing and excludes retired rules", () => {
  const fib = { id:1, kind:"fib", coin:"BTC", status:"live", params:{ drawingId:"leg" } };
  const alert = {id:2, kind:"fib_alert", coin:"BTC", status:"live", params:{fibId:1,from:.618,to:.66}};
  const rows = [fib, alert, {...alert,id:3,status:"done"}, {...alert,id:4,coin:"ETH"},
    {...alert,id:5,params:{fibId:6}}, {...fib,id:6,status:"stopped",params:{drawingId:"old"}}] as RuleView[];
  expect(drawingAlerts(rows,"BTC","leg")).toEqual([alert]);
  expect(drawingAlerts(rows,"ETH","leg")).toEqual([]);
  expect(drawingAlerts(rows,"BTC","old")).toEqual([]);
  expect(drawingAlerts(rows,undefined,"leg")).toEqual([]);
  expect(drawingAlerts(undefined,"BTC","leg")).toEqual([]);
});

it("keeps terminal-only shortcuts out of shared charts", () => {
  expect(shortcutList(true,true).some(([k]) => k === "Tab")).toBe(true);
  expect(shortcutList(true).some(([k]) => k === "Tab")).toBe(false);
});

it("restores only display metadata for a paired workspace", () => {
  const a = { symbol:"ES", interval:"15m", feed:"sheet" };
  const b = { ...a, symbol:"NQ" };
  const pair = { key:"sheet/NQ", name:"Indices" };
  const view = workspace.parse({active:a, tabs:[{...a,pair:{...pair,confirm:true,quantity:3}},b],indicators:{}});
  expect(view.tabs).toEqual([{...a,pair},b]);
});
