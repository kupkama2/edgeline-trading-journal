import { expect, it } from "vitest";
import { groupExits } from "../client/src/lib/group-exits";

const positions = [{key:"a"}, {key:"b"}];
const orders = [{key:"stop", parent:"b"}, {key:"target", parent:"b"}, {key:"entry"}, {key:"other", parent:"c"}];

it("shows each linked exit once and keeps entries and unmatched orders separate", () => {
  const grouped = groupExits(positions, orders, true);
  expect([...grouped.exits]).toEqual([["b", orders.slice(0, 2)]]);
  expect(grouped.separate).toEqual(orders.slice(2));
});

it("keeps all orders visible for partial data, filtered parents and duplicate keys", () => {
  expect(groupExits(positions, orders, false).separate).toEqual(orders);
  expect(groupExits(positions.slice(0,1), orders, true).separate).toEqual(orders);
  expect(groupExits([...positions, positions[1]], orders, true).separate).toEqual(orders);
});
