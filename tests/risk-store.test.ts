import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onRisk, readRisk, saveRisk, useRisk } from "../client/src/lib/venues";

const HL = "edgeline.terminal.hl-risk.v1";
const kept = new Map<string, string>();
let page: EventTarget;
/** Another tab wrote (or cleared) storage: this page only gets the event. */
const otherTab = (key: string | null, value?: string) => {
  if (key == null) kept.clear();
  else kept.set(key, value!);
  page.dispatchEvent(Object.assign(new Event("storage"), { key }));
};
beforeEach(() => {
  kept.clear();
  page = new EventTarget();
  vi.stubGlobal("window", page);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

it("tells every reader when the risk is set on this page, once it can be read", () => {
  const seen: string[] = [];
  const offA = onRisk(() => seen.push(`a ${readRisk("hl")}`));
  const offB = onRisk(() => seen.push(`b ${readRisk("hl")}`));
  saveRisk("hl", "25");
  expect(seen).toEqual(["a 25", "b 25"]);
  offA();
  saveRisk("hl", "30");
  expect(seen).toEqual(["a 25", "b 25", "b 30"]);
  offB();
});

it("tells them when another tab sets it or clears storage, and not for another key", () => {
  const seen: string[] = [];
  const off = onRisk(() => seen.push(readRisk("hl")));
  otherTab(HL, "40");
  otherTab("edgeline.chat.open", "1");
  otherTab(null);
  expect(seen).toEqual(["40", "100"]);
  off();
  otherTab(HL, "50");
  expect(seen).toEqual(["40", "100"]);
});

it("listens to other tabs again after everyone left and one came back", () => {
  onRisk(() => {})();
  let n = 0;
  const off = onRisk(() => n++);
  otherTab(HL, "40");
  expect(n).toBe(1);
  off();
});

it("draws the risk as it is now, and the default when none is kept or storage is blocked", () => {
  const Risk = () => createElement("i", null, useRisk("hl"));
  const drawn = () => renderToStaticMarkup(createElement(Risk));
  expect(drawn()).toBe("<i>100</i>");
  saveRisk("hl", "25");
  expect(drawn()).toBe("<i>25</i>");
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
  expect(drawn()).toBe("<i>100</i>");
});

/*
 * The chat's Arm button says the risk and sends it. It is told of a change by saveRisk alone, so a second way of
 * writing the key would leave an old amount on the button, and in the order.
 */
it("only venues.ts reads or writes the risk keys, and a chat bubble reads no storage of its own", () => {
  const root = join(__dirname, "../client/src");
  const uses = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && /terminal\.(hl|ownit)-risk|(HL|OWNIT)_RISK_KEY/.test(readFileSync(join(root, f), "utf8")));
  expect(uses).toEqual([join("lib", "venues.ts")]);
  const panel = readFileSync(join(root, "components/chat-panel.tsx"), "utf8");
  const bubble = panel.slice(panel.indexOf("function ChartCard("), panel.indexOf("function NotesButton(")) + panel.slice(panel.indexOf("const Bubble = memo("), panel.indexOf("export default function ChatPanel("));
  expect(bubble).toContain("function ProposalRow(");
  expect(bubble).not.toMatch(/localStorage|sessionStorage|\bread\(|Date\.now/);
});
