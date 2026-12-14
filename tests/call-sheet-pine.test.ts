import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pragueDaysAgo, renameToLevels } from "../server/call-sheet-pine";

/**
 * The "Levels" indicator built on the server, as the hourly task builds it: generator, post-processing,
 * rename, patch. The real scripts are private documents; these stand-ins only show the steps run in
 * order, on the right inputs, and that a failing step is said rather than hidden.
 */
const DB = !!process.env.DATABASE_URL;
let hasPython = true;
try {
  execFileSync("python3", ["-c", "print(1)"]);
} catch {
  hasPython = false;
}

const GEN = `import os, sys, json, pathlib
calls = sorted(p.stem for p in pathlib.Path(sys.argv[1]).glob("*.json"))
trades = sorted(p.stem for p in pathlib.Path(sys.argv[2]).glob("*.json"))
lite = os.environ.get("LITE") == "1"
print('//@version=6')
print('indicator("Old name", "Old", overlay=true)')
print("// calls " + " ".join(calls))
print("// trades " + " ".join(trades))
if lite: print("// lite")
sys.stderr.write("SIZE %d bytes, %d levels, %d trades (%s)\\n" % (50000 if lite else 70000, len(calls), len(trades), "lite" if lite else "compact"))
`;
const POST = `import sys
s = open(sys.argv[1]).read()
sys.stdout.write(s + "// post\\n")
`;
const PATCH_OK = `import sys
s = open(sys.argv[1]).read()
if 'indicator("Levels"' not in s: sys.exit("rename missing")
sys.stdout.write(s + "// patched\\n")
`;
const PATCH_BAD = `import sys
sys.exit("anchor missing")
`;

describe("the indicator's name", () => {
  it("becomes Levels, title and short title", () => {
    expect(renameToLevels('//@version=6\nindicator("Old levels name", "OLD", overlay=true)')).toBe('//@version=6\nindicator("Levels", "Levels", overlay=true)');
    expect(renameToLevels('indicator("X", shorttitle = "Y", overlay=true)')).toBe('indicator("Levels", shorttitle = "Levels", overlay=true)');
  });
  it("counts ten days back from today in Prague", () => {
    expect(pragueDaysAgo(10, Date.parse("2026-12-08T23:30:00Z"))).toBe("2026-11-29");
    expect(pragueDaysAgo(10, Date.parse("2026-12-08T12:00:00Z"))).toBe("2026-11-28");
  });
});

describe.skipIf(!DB || !hasPython)("building the indicator on the server", () => {
  it("runs generator, post, rename and patch in order on the last ten days and the live trades", async () => {
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    const at = new Date().toISOString();
    const today = pragueDaysAgo(0);
    const put = (c: string, id: string, data: unknown) => callSheetStore.set(c, id, JSON.stringify(data), at);
    await put("meta", "pinegen", { code: GEN });
    await put("meta", "pinepost", { code: POST });
    await put("meta", "pinepatch", { code: PATCH_OK, version: "test" });
    await put("calls", `${today}__pine-recent`, { date: today, source: "c-one", items: [] });
    await put("calls", "2000-01-01__pine-old", { date: "2000-01-01", source: "c-one", items: [] });
    await put("trades", "pine-open", { status: "open", source: "c-one", instrument: "AAA" });
    await put("trades", "pine-closed", { status: "win", source: "c-one", instrument: "AAA" });

    const { pineIndicator } = await import("../server/call-sheet-pine");
    const b = await pineIndicator();
    expect(b.code).toContain(`__pine-recent`);
    expect(b.code).not.toContain("pine-old");
    expect(b.code).toMatch(/\/\/ trades .*pine-open/);
    expect(b.code).not.toContain("pine-closed");
    // Over 60,000 bytes the lite build is taken, then post, rename and patch, in that order.
    expect(b.build).toBe("lite");
    expect(b.code).toContain('indicator("Levels", "Levels", overlay=true)');
    expect(b.code.indexOf("// lite")).toBeLessThan(b.code.indexOf("// post"));
    expect(b.code.indexOf("// post")).toBeLessThan(b.code.indexOf("// patched"));
    expect(b.notes).toEqual([]);
    expect(b.bytes).toBe(Buffer.byteLength(b.code));
    expect(b.trades).toBeGreaterThanOrEqual(1);

    // A patch that fails stops the build: the unstyled indicator is never handed out.
    await put("meta", "pinepatch", { code: PATCH_BAD, version: "bad" });
    await expect(pineIndicator()).rejects.toThrow(/levels_patch.*failed.*anchor missing/);

    for (const [col, id] of [["meta", "pinegen"], ["meta", "pinepost"], ["meta", "pinepatch"], ["calls", `${today}__pine-recent`], ["calls", "2000-01-01__pine-old"], ["trades", "pine-open"], ["trades", "pine-closed"]]) await callSheetStore.remove(col, id);
  });
});

import { pineHash } from "../server/call-sheet-pine";
describe("the indicator's hash", () => {
  it("leaves out the generated-on stamp, as the hourly push compares it", () => {
    const a = '//@version=6\n// Generated from the Call Sheet on 2026-12-12 10:00\nindicator("Levels")\n';
    const b = a.replace("10:00", "11:00");
    expect(pineHash(a)).toBe(pineHash(b));
    expect(pineHash(a)).not.toBe(pineHash(a.replace("Levels", "Other")));
    // The same as `grep -v '^// Generated from the Call Sheet on' file | sha256sum`.
    expect(pineHash(a)).toBe(createHash("sha256").update('//@version=6\nindicator("Levels")\n').digest("hex"));
  });
});

import { callForPine, callsUpTo } from "../server/call-sheet-pine";
describe("a call as the indicator's generator reads it", () => {
  const lv = (call: Record<string, any>) => callForPine(call).items[0].levels as Record<string, any>[];
  it("turns prices written as text into numbers and puts a zone low to high", () => {
    const out = lv({ items: [{ instrument: "ES", levels: [{ label: "nVAH", price: "7,195", tradable: true }, { label: "pwPOC", price: 7255, priceHigh: 7249.89 }] }] });
    expect(out[0].price).toBe(7195);
    expect(out[1]).toMatchObject({ price: 7249.89, priceHigh: 7255 });
  });
  it("marks a one-price level the Call Sheet draws as a box, and leaves the others", () => {
    const out = lv({ items: [{ instrument: "ES", levels: [
      { label: "nVAH", price: 7195, tradable: true },
      { label: "Box: pwVAH (short)", price: 7305 },
      { label: "Key", price: 7248, tradable: false },
      { label: "Scalp line", price: 7100, tradable: true, horizon: "scalp" },
    ] }] });
    expect(out.map((l) => !!l.chartBox)).toEqual([true, true, false, false]);
  });
  it("gives a zone with nothing inside its two edges as levels, and leaves a zone that has its own", () => {
    const out = lv({ items: [{ instrument: "ES", levels: [
      { label: "Box: nwVAL (short)", price: 7341, priceHigh: 7347, kind: "resistance", tradable: true },
      { label: "Box: SFP of the lows (long)", price: 6973.75, priceHigh: 6982.5, kind: "support" },
      { label: "SFP (in box)", price: 6982.5, kind: "support" },
    ] }] });
    const edges = out.slice(3);
    expect(edges).toEqual([
      { label: "nwVAL (short) (in box)", price: 7347, kind: "resistance", tradable: true },
      { label: "nwVAL (short) (in box)", price: 7341, kind: "resistance", tradable: true },
    ]);
  });
  it("reads the newest call date from the stamp", () => {
    expect(callsUpTo("// Generated from the Call Sheet on 2026-12-14: 80 levels and 3 trades on 9 symbols, calls up to 2026-12-14.")).toBe("2026-12-14");
    expect(callsUpTo("no stamp")).toBeNull();
  });
});

import { letScalpThrough } from "../server/call-sheet-pine";
describe("scalp-only levels on ES, NQ and BTC", () => {
  const filter =
    "if array.get(keep, q0) and kOn0 and nr0 and (showScalp or array.get(aSty, q0) != 2) and (array.get(aBoxed, q0) or not onlyBox) and (not (esnqBox and isEsNq) or (onlyCo != \"All\" and onlyCo != \"SEV\") or array.get(aBoxRaw, q0)) and (not sigBox or not (isEsNq or isBtc) or array.get(aBoxed, q0) or sigKw(array.get(aTxt, q0)))";
  it("pass the boxed-only filters there, still behind the indicator's own scalp switch", () => {
    const out = letScalpThrough(filter)!;
    expect(out).toContain("(not (esnqBox and isEsNq) or array.get(aSty, q0) == 2 or ");
    expect(out).toContain("(not sigBox or not (isEsNq or isBtc) or array.get(aSty, q0) == 2 or ");
    expect(out).toContain("(showScalp or array.get(aSty, q0) != 2)");
  });
  it("leaves code without the filters as it is, and says so when they changed shape", () => {
    expect(letScalpThrough("indicator(\"Levels\")")).toBe("indicator(\"Levels\")");
    expect(letScalpThrough("esnqBox = input.bool(true)\nif esnqBox and isEsNq")).toBeNull();
  });
});
