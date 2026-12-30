import { expect, it } from "vitest";
import { boardOf, ownitView } from "@shared/accounts";
import { emptyFollow, FOLLOW, type FollowTrade } from "@shared/ownit-follow";
import { executionHealth } from "@shared/execution-health";

const now = 1_800_000_000_000;
const t: FollowTrade = { id: "call", source: "teacher", at: now, coin: "ABC", long: true, entry: 100, stop: 95, target: 120, risk: 50, size: 10, state: "open", left: 4, fill: 99, openedAt: now };
const read = (trade: FollowTrade) => boardOf([ownitView({ ...emptyFollow(), on: true, readAt: now, trades: [trade] }, now)]);

it("asks for a look only where an account stopped itself or a stop is not confirmed", () => {
  expect(executionHealth(read(t))).toMatchObject([{ attention: false, status: "On" }]);
  expect(executionHealth(read({ ...t, bare: FOLLOW.gone }))).toMatchObject([{ attention: true, status: "1 stop unconfirmed" }]);
  const board = read(t);
  board.accounts[0].halted = "Check account";
  expect(executionHealth(board)).toMatchObject([{ attention: true, status: "Check account" }]);
  expect(executionHealth(boardOf([]))).toEqual([]);
});

it("stays quiet about a computer that is off overnight and about his own positions", () => {
  const board = read(t);
  board.accounts[0].at = now - 8 * 3_600_000;
  board.accounts[0].extra = 1;
  expect(executionHealth(board)).toMatchObject([{ attention: false }]);
  board.accounts[0].on = false;
  expect(executionHealth(board)).toMatchObject([{ attention: false, status: "Off" }]);
});
