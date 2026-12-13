import { describe, expect, it } from "vitest";
import { cardsFor, type CoachCard } from "../server/coach-rules";

const card = (id: string, markets: string[]): CoachCard => ({ id, name: id, markets, timeframes: ["1h"], body: `# ${id}` });
const cards = [card("c-one", ["BTC", "alts"]), card("c-two", ["ES", "NQ"]), card("c-three", ["gold", "forex"]), card("c-four", ["ETH"])];

describe("the coaches' rule cards for a market", () => {
  it("gives every card without a market", () => {
    expect(cardsFor(cards, null).map((c) => c.id)).toEqual(["c-one", "c-two", "c-three", "c-four"]);
  });
  it("matches a coin to the crypto cards, by name or as an alt", () => {
    expect(cardsFor(cards, "BTCUSDT").map((c) => c.id)).toEqual(["c-one"]);
    expect(cardsFor(cards, "SOL").map((c) => c.id)).toEqual(["c-one"]);
    expect(cardsFor(cards, "ETH").map((c) => c.id)).toEqual(["c-one", "c-four"]);
  });
  it("matches index futures and gold to theirs", () => {
    expect(cardsFor(cards, "NQ").map((c) => c.id)).toEqual(["c-two"]);
    expect(cardsFor(cards, "XAU").map((c) => c.id)).toEqual(["c-three"]);
    expect(cardsFor(cards, "EURUSD").map((c) => c.id)).toEqual(["c-three"]);
  });
});
