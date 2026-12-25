import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useLiveKlines, type Candle, type Feed } from "../client/src/lib/terminal";
import { useTicketFields } from "../client/src/lib/ticket-fields";

/** Every drawing counts, the first after a switch too: on a real page that one is on screen, and a click can land on it. */
const sockets: Sock[] = [];
class Sock {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send() {}
  close() {}
}

const g = globalThis as any;
const was = { window: g.window, document: g.document, WebSocket: g.WebSocket };
beforeAll(() => {
  // As much of a browser as React needs to draw nothing.
  const doc: any = { nodeType: 9, nodeName: "#document", addEventListener() {}, removeEventListener() {}, visibilityState: "visible", activeElement: null };
  doc.defaultView = g.window = { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, getSelection: () => null };
  g.document = doc;
  g.WebSocket = Sock;
  g.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => void Object.assign(g, was));

/** Draws a hook with these props and keeps what each drawing that reached the page showed. */
function mount<P extends object, R>(use: (p: P) => R) {
  const shown: R[] = [];
  const View = (p: P) => {
    const r = use(p);
    // Written as the drawing is put on the page, not while it is worked out: a drawing thrown away is never seen.
    return createElement(Probe, { r } as any);
  };
  const Probe = ({ r }: { r: R }) => (shown.push(r), null);
  const root = createRoot({ nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: g.document, addEventListener() {}, removeEventListener() {}, textContent: "" } as any);
  const draw = (p: P) => act(async () => root.render(createElement(View, p)));
  return { shown, draw, end: () => act(async () => root.unmount()) };
}

const T0 = 1_797_000_000_000;
const bars = (price: number): Candle[] => [0, 1, 2].map((i) => ({ t: T0 + i * 900_000, o: price, h: price, l: price, c: price, v: 1 }));

describe("from one market to another", () => {
  it("never shows the last market's live price as the new one's", async () => {
    const v = mount((p: { symbol: string; feed: Feed; history: Candle[] }) => useLiveKlines(p.symbol, "15m", p.history, p.feed).candles.at(-1)?.c);
    await v.draw({ symbol: "SOL", feed: "hyperliquid", history: bars(135) });
    const tick = { channel: "candle", data: { s: "SOL", i: "15m", t: T0 + 1_800_000, o: "135", h: "135", l: "134", c: "134.79", v: "2" } };
    await act(async () => {
      sockets.at(-1)!.onopen?.();
      sockets.at(-1)!.onmessage?.({ data: JSON.stringify(tick) });
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(v.shown.at(-1)).toBe(134.79);
    v.shown.length = 0;
    // BTC was looked at before: its bars are there at once.
    await v.draw({ symbol: "BTCUSDT", feed: "binance", history: bars(60_000) });
    expect(v.shown.length).toBeGreaterThan(0);
    expect(v.shown.every((c) => c === 60_000)).toBe(true);
    await v.end();
  });

  it("starts the ticket empty, and keeps what was typed while the market stays", async () => {
    const v = mount((p: { symbol: string; tick: number }) => useTicketFields(p.symbol));
    await v.draw({ symbol: "ETHUSDT", tick: 0 });
    await act(async () => {
      const f = v.shown.at(-1)!;
      f.setEntry("2000");
      f.setStop("1950");
      f.setTargets(["2100"]);
      f.setQty("3");
    });
    await v.draw({ symbol: "ETHUSDT", tick: 1 });
    expect(v.shown.at(-1)).toMatchObject({ entry: "2000", stop: "1950", targets: ["2100"], qty: "3" });
    v.shown.length = 0;
    await v.draw({ symbol: "BTCUSDT", tick: 2 });
    expect(v.shown.length).toBeGreaterThan(0);
    for (const f of v.shown) expect(f).toMatchObject({ entry: "", stop: "", targets: [""], qty: "" });
    await v.end();
  });
});
