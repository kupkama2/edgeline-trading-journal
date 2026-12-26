import { expect, it } from "vitest";
import { homePosition } from "../client/src/lib/home-position";

it("anchors filled positions on their fill and unknown times on the last bar", () => {
  expect(homePosition({price:100, opened:1234000, stop:101, target:95}, false))
    .toMatchObject({from:1234, whole:true, entry:100, stop:101, target:95, ahead:false, latest:false});
  expect(homePosition({price:100}, false)).toMatchObject({latest:true, stop:null, target:null});
});
it("projects the resting limit and never treats an exit as an entry", () => {
  expect(homePosition({price:99, entry:100, pending:true, stop:95, target:110}, true))
    .toMatchObject({entry:99, ahead:true, stop:95, target:110});
  expect(homePosition({price:95, entry:100, stop:95}, true)?.entry).toBe(100);
  expect(homePosition({price:95}, true)).toBeNull();
});
