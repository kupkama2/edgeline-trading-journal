import { QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { invalidateCallSheet } from "../client/src/lib/call-sheet";
import { queryClient } from "../client/src/lib/queryClient";

/*
 * The server says "the sheet is at number N" with every change and some price runs. An unchanged sheet is a 304: the
 * browser hands the page its own copy, whose number is the one it had when it was sent, maybe by the server before.
 */
const settle = () => new Promise((r) => setTimeout(r, 10));
let stop = () => {};
afterEach(() => {
  stop();
  queryClient.clear();
});
const open = async (answer: () => Promise<unknown>) => {
  const read = vi.fn(answer);
  stop = new QueryObserver(queryClient, { queryKey: ["/api/call-sheet"], queryFn: read }).subscribe(() => {});
  await settle();
  return read;
};

it("reads the sheet once for a number, though the copy it gets back still says the old one", async () => {
  const read = await open(async () => ({ gen: 5 }));
  expect(read).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 3; i++) {
    invalidateCallSheet(true, 100);
    await settle();
  }
  expect(read).toHaveBeenCalledTimes(2);
  // The next change is read, and so is one whose first read failed.
  invalidateCallSheet(false, 101);
  await settle();
  expect(read).toHaveBeenCalledTimes(3);
  read.mockRejectedValueOnce(new Error("502"));
  invalidateCallSheet(false, 102);
  await settle();
  invalidateCallSheet(true, 102);
  await settle();
  expect(read).toHaveBeenCalledTimes(5);
});

it("does not count a first read that was already on its way as the new number", async () => {
  let answer = (_: unknown) => {};
  const read = await open(() => new Promise((r) => (answer = r)));
  invalidateCallSheet(false, 200);
  answer({ gen: 199 });
  await settle();
  const before = read.mock.calls.length;
  invalidateCallSheet(true, 200);
  await settle();
  expect(read).toHaveBeenCalledTimes(before + 1);
});
