import { describe, expect, it } from "vitest";
import { pegStep } from "../shared/ownit-peg";

const sent = { long: true, entry: 100, stop: 98, target: 106, pegFailed: null as number | null };
const live = (entry: number, stop: number | null = null, target: number | null = null) => ({ status: "live", state: { entry, stop, target } });

describe("a following order passed on to Ownit", () => {
  it("does nothing while the level has not moved", () => {
    expect(pegStep(sent, live(100))).toBeNull();
  });
  it("moves the entry, with the venue's stop and target", () => {
    expect(pegStep(sent, live(101, 99, 107))).toEqual({ kind: "move", from: 100, to: 101, stop: 99, target: 107, exitsFirst: false });
  });
  it("keeps the distance where the rule has no target", () => {
    expect(pegStep(sent, live(99, 97))).toEqual({ kind: "move", from: 100, to: 99, stop: 97, target: 105, exitsFirst: true });
  });
  it("moves the stop first when a short's entry rises toward it", () => {
    const s = pegStep({ ...sent, long: false, stop: 102, target: 94 }, live(101, 103, 95));
    expect(s).toMatchObject({ kind: "move", exitsFirst: true });
  });
  it("does not ask again for a move Ownit refused", () => {
    expect(pegStep({ ...sent, pegFailed: 101 }, live(101))).toBeNull();
    expect(pegStep({ ...sent, pegFailed: 101 }, live(102))).toMatchObject({ kind: "move", to: 102 });
  });
  it("lets go when the rule ended or is gone", () => {
    expect(pegStep(sent, { status: "done", note: "filled", state: { entry: 101 } })).toEqual({ kind: "drop", why: "filled" });
    expect(pegStep(sent, undefined)).toMatchObject({ kind: "drop" });
  });
});
