import { QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProprSend } from "../client/src/components/propr-act";
import { queryClient } from "../client/src/lib/queryClient";

/** The hook as a card or a row of the page holds it. */
function held(card?: string, row?: boolean) {
  let s!: ReturnType<typeof useProprSend>;
  const Show = () => ((s = useProprSend(card, row)), null);
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Show)));
  return s;
}
const say = (status: number, message: string) => new Response(JSON.stringify({ message }), { status, headers: { "Content-Type": "application/json" } });
let sent: string[] = [];
let answers: (() => Response)[] = [];
beforeEach(() => {
  sent = [];
  vi.stubGlobal("fetch", async (_: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body).nonce);
    return answers.shift()!();
  });
});
afterEach(() => vi.unstubAllGlobals());

const half = { do: "close", position: "P", pct: 50 } as const;
const lost = () => {
  throw new TypeError("Failed to fetch");
};
const busy = () => say(409, "Busy. Try again.");
const done = () => say(200, "ok");

it("keeps one number for a half taken off until it has an answer, a Busy in between or not", async () => {
  const s = held();
  answers = [lost, busy, () => say(502, "Bad gateway"), busy, done, done];
  for (let i = 0; i < 5; i++) await s.send(half);
  expect(new Set(sent).size).toBe(1);
  // Answered: the next is another half.
  await s.send(half);
  expect(sent[5]).not.toBe(sent[0]);
});
it("gives a press after a plain no a number of its own, as one too old to be sent again", async () => {
  const s = held();
  answers = [busy, lost, () => say(409, "That press is too old. Press again."), done];
  for (let i = 0; i < 4; i++) await s.send(half);
  expect(sent[1]).not.toBe(sent[0]);
  expect(sent[2]).toBe(sent[1]);
  expect(sent[3]).not.toBe(sent[2]);
});
it("does not lend the number to another act", async () => {
  const s = held();
  answers = [lost, done];
  await s.send(half);
  await s.send({ do: "close", position: "P" });
  expect(sent[1]).not.toBe(sent[0]);
});
it("remembers a row's press without an answer when the page is left and opened again, and nothing it said", async () => {
  answers = [lost, done, done];
  await held("position P", true).send(half);
  const again = held("position P", true);
  expect(again).toMatchObject({ busy: false, error: null, done: null });
  await again.send(half);
  expect(sent[1]).toBe(sent[0]);
  const third = held("position P", true);
  expect(third.done).toBeNull();
  await third.send(half);
  expect(sent[2]).not.toBe(sent[0]);
});
