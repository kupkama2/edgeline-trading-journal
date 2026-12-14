import { describe, expect, it } from "vitest";
import { dropSpikes } from "../shared/spikes";

const id = (v: number) => v;
describe("dropSpikes", () => {
  it("drops a single bad read and a short run of them", () => {
    expect(dropSpikes([50, 51, 500, 52, 53], id)).toEqual([50, 51, 52, 53]);
    expect(dropSpikes([50, 51, 430, 420, 51, 52], id)).toEqual([50, 51, 51, 52]);
    expect(dropSpikes([50, 51, 2, 52], id)).toEqual([50, 51, 52]);
  });
  it("keeps a step that stays, and a jump at the end", () => {
    expect(dropSpikes([50, 51, 120, 121, 122, 123, 124, 125], id)).toEqual([50, 51, 120, 121, 122, 123, 124, 125]);
    expect(dropSpikes([50, 51, 52, 400], id)).toEqual([50, 51, 52, 400]);
  });
  it("leaves ordinary moves alone", () => {
    const s = [100, 110, 95, 120, 105];
    expect(dropSpikes(s, id)).toEqual(s);
  });
});
