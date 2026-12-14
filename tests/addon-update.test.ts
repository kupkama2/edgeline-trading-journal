import { describe, expect, it } from "vitest";
import { newer } from "../client/src/components/addon-update";

describe("a newer add-on", () => {
  it("compares versions part by part, as numbers", () => {
    expect(newer("0.19.0", "0.18.0")).toBe(true);
    expect(newer("0.10.0", "0.9.9")).toBe(true);
    expect(newer("0.18.0", "0.18.0")).toBe(false);
    expect(newer("0.18", "0.18.0")).toBe(false);
    expect(newer("0.17.0", "0.18.0")).toBe(false);
  });
});
