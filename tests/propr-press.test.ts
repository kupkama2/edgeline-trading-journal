import { QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProprSend } from "../client/src/components/propr-act";
import type { DeskAct } from "@shared/propr-desk";
import { queryClient } from "../client/src/lib/queryClient";

/** The hook as a card or a row of the page holds it. */
function held(card?: string) {
  let s!: ReturnType<typeof useProprSend>;
  const Show = () => ((s = useProprSend(card)), null);
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Show)));
  return s;
}
const say = (status: number, message: string) => new Response(JSON.stringify({ message }), { status, headers: { "Content-Type": "application/json" } });
let n = 0;
/** Of another position in each test. */
let half: DeskAct & { position: string } = { do: "close", position: "P", pct: 50 };
let sent: string[] = [];
let answers: (() => Response | Promise<Response>)[] = [];
beforeEach(() => {
  sent = [];
  half = { ...half, position: `P${++n}` };
  vi.stubGlobal("fetch", async (_: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body).nonce);
    return answers.shift()!();
  });
});
afterEach(() => vi.unstubAllGlobals());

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
  await s.send({ do: "close", position: half.position });
  expect(sent[1]).not.toBe(sent[0]);
});
it("is the same press when the row is left and shown again, answered with nothing before that or after", async () => {
  for (const late of [false, true]) {
    half = { ...half, position: `P${++n}` };
    sent = [];
    let fail!: (e: Error) => void;
    answers = [() => new Promise<Response>((_, no) => (fail = no)), busy, busy, done, done];
    const first = held().send(half);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const again = held();
    expect(again).toMatchObject({ busy: false, error: null, done: null });
    const drop = async () => (fail(new TypeError("Failed to fetch")), void (await first));
    if (!late) await drop();
    await again.send(half);
    if (late) await drop();
    await again.send(half);
    await again.send(half);
    expect(sent).toHaveLength(4);
    expect(new Set(sent).size).toBe(1);
    await again.send(half);
    expect(sent[4]).not.toBe(sent[0]);
  }
});
it("is the same press with another act in between", async () => {
  const s = held();
  answers = [lost, busy, done, done];
  await s.send(half);
  await s.send({ do: "protect", position: half.position, stop: 90 });
  await s.send({ do: "protect", position: half.position, stop: 91 });
  await s.send(half);
  expect(sent[3]).toBe(sent[0]);
  expect(new Set(sent).size).toBe(3);
});
it("asks anew for a stop that another one came after", async () => {
  const s = held();
  const at = (stop: number) => s.send({ do: "protect", position: half.position, stop });
  answers = [lost, done, done];
  await at(95);
  await at(90);
  await at(95);
  expect(new Set(sent).size).toBe(3);
});
it("does not take one card's press for another's that does the same", async () => {
  answers = [lost, done];
  await held("a").send(half);
  await held("b").send(half);
  expect(sent[1]).not.toBe(sent[0]);
});
