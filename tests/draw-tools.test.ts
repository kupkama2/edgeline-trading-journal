import { describe, expect, it } from "vitest";
import { ALT_TOOLS, chartKey } from "../client/src/lib/chart-keys";
import { DEFAULT_BAR, TOOLS, TOOL_GROUPS, barOf, groupOf, moveTool, toggleTool, toolOf, topOf } from "../client/src/lib/draw-tools";
import { addLevel, applyTemplate, dashOf, levelRows, parseColor, setDash, setLevel, setSwatch, setWidth, swatches, templateOf, toColor, widthOf } from "../client/src/lib/drawing-style";

describe("the drawing bar", () => {
  it("starts in TradingView's order, every tool once", () => {
    expect(DEFAULT_BAR.slice(0, 7)).toEqual(["a:cursor", "g:lines", "g:fib", "g:patterns", "g:forecast", "g:shapes", "g:text"]);
    expect(new Set(TOOLS.map((t) => t.kind)).size).toBe(TOOLS.length);
  });
  it("lands a dragged button where it was dropped, up or down", () => {
    expect(moveTool(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveTool(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveTool(["a", "b"], "x", "b")).toEqual(["a", "b"]);
  });
  it("hides a button and puts it back where it belongs", () => {
    const less = toggleTool(DEFAULT_BAR, "g:patterns");
    expect(less).not.toContain("g:patterns");
    expect(toggleTool(less, "g:patterns")).toEqual(DEFAULT_BAR);
  });
  it("pins a single tool after the tools, ahead of the ruler", () => {
    const more = toggleTool(DEFAULT_BAR, "rectangle");
    expect(more[more.indexOf("rectangle") + 1]).toBe("a:measure");
  });
  it("reads a saved bar: unknown and doubled entries dropped, an empty one kept, a broken one the default", () => {
    expect(barOf('["g:fib","nope","g:fib","rectangle"]')).toEqual(["g:fib", "rectangle"]);
    expect(barOf("[]")).toEqual([]);
    for (const raw of [null, "{", '["nope"]', "3"]) expect(barOf(raw)).toEqual(DEFAULT_BAR);
  });
  it("shows a group's last used tool, and its first when that is not one of its own", () => {
    const g = groupOf("g:lines")!;
    expect(topOf(g, { "g:lines": "ray" }).kind).toBe("ray");
    expect(topOf(g, { "g:lines": "rectangle" }).kind).toBe("trend-line");
    for (const x of TOOL_GROUPS) expect(topOf(x, {})).toBe(x.sections[0].tools[0]);
  });
  it("picks TradingView's keys, each a tool the bar has", () => {
    for (const [code, tool] of [["KeyJ", "horizontal-ray"], ["KeyV", "vertical-line"], ["KeyC", "cross-line"]]) expect(chartKey({ key: "x", code, altKey: true }, "")).toEqual({ type: "tool", tool });
    for (const kind of Object.values(ALT_TOOLS)) expect(toolOf(kind)).toBeDefined();
  });
});

describe("a drawing's look", () => {
  it("reads and writes a colour with its opacity", () => {
    const c = toColor("#2962ff", 0.5);
    expect(parseColor(c)).toMatchObject({ hex: "#2962ff" });
    expect(parseColor(c)!.a).toBeCloseTo(0.5, 1);
  });
  it("changes one thing and leaves the rest", () => {
    const s = { color: "#ffffff", width: 1, lineStyle: "solid", extendLeft: true };
    const next = setDash("trend-line", setWidth("trend-line", s, 3), "dotted");
    expect([widthOf("trend-line", next), dashOf("trend-line", next), next.color, next.extendLeft]).toEqual([3, "dotted", "#ffffff", true]);
    const line = swatches("trend-line", s)[0];
    expect(setSwatch("trend-line", s, line.id, "#f23645", 1)).toMatchObject({ width: 1 });
    expect(s.color).toBe("#ffffff");
  });
  it("adds a level among the others and changes one alone", () => {
    const s = { levels: [0, 0.5, 1].map((coeff) => ({ coeff, color: "#888888", visible: true, width: 1, style: "solid" })) };
    const more = addLevel(s, 0.618);
    expect(levelRows(more).map((l) => l.coeff).sort()).toEqual([0, 0.5, 0.618, 1]);
    const off = setLevel(s, 1, { visible: false });
    expect(levelRows(off).filter((l) => l.visible)).toHaveLength(2);
  });
  it("a template carries the look, not what belongs to the drawing it was saved from", () => {
    const from = { color: "#f23645", width: 4, edgelineFade: false, edgelineTemplate: "Bull" };
    expect(templateOf(from)).toEqual({ color: "#f23645", width: 4 });
    expect(applyTemplate({ color: "#ffffff", edgelineFade: false }, { color: "#f23645" })).toEqual({ color: "#f23645", edgelineFade: false });
  });
});
