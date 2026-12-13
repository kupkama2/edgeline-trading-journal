import { describe, expect, it } from "vitest";
import { isStaleChunk, reloadForNewBuild } from "../client/src/lib/new-build";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("a deploy while a tab is open", () => {
  it("knows a script of an old build from any other failure", () => {
    expect(isStaleChunk(new TypeError("Failed to fetch dynamically imported module: https://x/assets/today-fNjAka0K.js"))).toBe(true);
    expect(isStaleChunk(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleChunk(new Error("Cannot read properties of undefined (reading 'entry')"))).toBe(false);
  });

  it("reloads once, and not again within a minute", () => {
    const store = memory();
    let reloads = 0;
    const reload = () => void reloads++;
    expect(reloadForNewBuild(1_000_000, store, reload)).toBe(true);
    expect(reloadForNewBuild(1_030_000, store, reload)).toBe(false);
    expect(reloads).toBe(1);
    expect(reloadForNewBuild(1_100_000, store, reload)).toBe(true);
    expect(reloads).toBe(2);
  });
});
