/** The rewrites of the chart library done as the bundle is built (vite.chart-speed.ts), run on the library itself. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chartSpeed } from "../vite.chart-speed";

const lib = path.resolve("node_modules/lightweight-charts/dist/lightweight-charts.production.mjs");
const canvas = pathToFileURL(createRequire(lib).resolve("fancy-canvas").replace(/[^\\/]*$/, "index.mjs")).href;
const dir = mkdtempSync(path.join(tmpdir(), "chart-speed-"));
/** The library with its private parts handed out: the chart's model, and how a date is written. */
const load = async (name: string, code: string) => {
  const file = path.join(dir, `${name}.mjs`);
  writeFileSync(file, `${code.replace(/from\s*"fancy-canvas"/, `from "${canvas}"`)}\nexport { qi as Model, Xi as writeDate };`);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
};

let was: any;
let now: any;
beforeAll(async () => {
  const code = readFileSync(lib, "utf8");
  was = await load("was", code);
  now = await load("now", chartSpeed().transform(code, lib)!.code);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A model with one pane of 800 by 500, counting what is asked of it. */
const model = (Model: any) => {
  const pane = { h: 500, $t() { return this.h; }, $o(h: number) { this.h = h; }, H_: vi.fn(), ou: vi.fn() };
  const m = Object.create(Model.prototype);
  Object.assign(m, { k_: 800, dd: [pane], ia: { H_: vi.fn() }, Ra: vi.fn(), kd: vi.fn() });
  return { m, pane };
};

describe("one drawing per price", () => {
  it("the library as shipped asks for another drawing when nothing changed size", () => {
    const { m, pane } = model(was.Model);
    m.Ed(pane, 500);
    m.H_(800);
    expect(pane.ou).toHaveBeenCalledTimes(2);
  });

  it("the same size asks for no second drawing", () => {
    const { m, pane } = model(now.Model);
    m.Ed(pane, 500);
    m.H_(800);
    expect(pane.ou).not.toHaveBeenCalled();
    expect(m.k_).toBe(800);
  });

  it("an option, a series or a pane changed still draws twice, though nothing changed size", () => {
    const { m, pane } = model(now.Model);
    m.ka();
    m.Ed(pane, 500);
    m.H_(800);
    expect(pane.ou).toHaveBeenCalledTimes(2);
    // Once: the price after it is an ordinary one again.
    m.__ka();
    m.Ed(pane, 500);
    m.H_(800);
    expect(pane.ou).toHaveBeenCalledTimes(2);
    expect(m.kd).toHaveBeenCalledTimes(2);
    // Both in one frame: the change still counts.
    m.ka();
    m.__ka();
    m.H_(800);
    expect(pane.ou).toHaveBeenCalledTimes(3);
  });

  it("every scale and view is brought up to date before the chart measures itself", () => {
    const { m, pane } = model(now.Model);
    const fresh = vi.fn();
    Object.assign(pane, { __fresh: fresh });
    m.__fresh();
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(m.Ra).toHaveBeenCalledTimes(1);
    expect(pane.ou).not.toHaveBeenCalled();
  });

  it("a new height or width still does", () => {
    const { m, pane } = model(now.Model);
    m.Ed(pane, 400);
    expect(pane.ou).toHaveBeenCalledTimes(1);
    expect(pane.h).toBe(400);
    m.H_(700);
    expect(pane.ou).toHaveBeenCalledTimes(2);
    expect(m.k_).toBe(700);
    expect(m.ia.H_).toHaveBeenLastCalledWith(700);
  });
});

describe("the date under the crosshair", () => {
  it("reads as the library writes it, in every month and language", () => {
    for (const lang of ["en-US", "en-GB", "cs-CZ", "fa-IR-u-ca-persian"])
      for (let m = 0; m < 30; m++) {
        const day = new Date(Date.UTC(2025, m, 9));
        for (const as of ["dd MMM 'yy", "dd MMMM yyyy"]) expect(now.writeDate(day, as, lang)).toBe(was.writeDate(day, as, lang));
      }
  });

  it("asks the browser for a month's name once", () => {
    const ask = vi.spyOn(Date.prototype, "toLocaleString");
    try {
      for (let d = 1; d <= 20; d++) now.writeDate(new Date(Date.UTC(1999, 4, d)), "dd MMM 'yy", "en-US");
      expect(ask.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      ask.mockRestore();
    }
  });
});
