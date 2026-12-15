/**
 * The Terminal chart's market flow: OI, funding and the liquidation map from
 * the server, and Binance's live liquidations straight from its stream in
 * the browser (Binance keeps no liquidation history to ask for later).
 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseForceOrder, type FlowData, type LiqEvent } from "@shared/terminal-flow";
import type { PositioningData } from "@shared/positioning";
import type { Feed } from "./terminal";

const BINANCE_WS = (import.meta as any).env?.VITE_BINANCE_FUTURES_WS ?? "wss://fstream.binance.com";

export function useTerminalFlow(symbol: string | null, interval: string, feed: Feed) {
  const venue = feed === "hyperliquid" ? "hyperliquid" : "binance";
  return useQuery<FlowData>({
    queryKey: [`/api/terminal/flow?symbol=${encodeURIComponent(symbol ?? "")}&interval=${interval}&venue=${venue}`],
    enabled: !!symbol && feed !== "sheet",
    refetchInterval: 60_000,
    placeholderData: (prev: unknown) => prev as any,
  });
}

/**
 * Positioning summed across the main exchanges (Coinalyze, owner only), on
 * the chart's own interval. Asked only while one of its panes is on; like
 * every poll here it stops while the tab is hidden.
 */
export function usePositioning(symbol: string | null, interval: string, feed: Feed, on: boolean) {
  const venue = feed === "hyperliquid" ? "hyperliquid" : "binance";
  return useQuery<PositioningData>({
    queryKey: [`/api/terminal/positioning?symbol=${encodeURIComponent(symbol ?? "")}&interval=${interval}&venue=${venue}`],
    enabled: on && !!symbol && feed !== "sheet",
    refetchInterval: 60_000,
    placeholderData: (prev: unknown) => prev as any,
  });
}

/**
 * Binance's liquidations for one symbol, as they happen, from the moment the
 * chart opens. The stream sends at most one per symbol per second, so a
 * cascade shows smaller than it was. Kept for the visit only.
 */
export function useLiveLiquidations(symbol: string | null, enabled: boolean): LiqEvent[] {
  const [events, setEvents] = useState<LiqEvent[]>([]);
  const buf = useRef<LiqEvent[]>([]);
  useEffect(() => {
    buf.current = [];
    setEvents([]);
    if (!symbol || !enabled) return;
    let gone = false;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Several can arrive in a second; the chart is redrawn at most once a second for them.
    const flush = setInterval(() => {
      if (buf.current.length) setEvents((was) => [...was, ...buf.current.splice(0)].slice(-5000));
    }, 1000);
    const open = () => {
      if (gone) return;
      try {
        ws = new WebSocket(`${BINANCE_WS}/ws/${symbol.toLowerCase()}@forceOrder`);
      } catch {
        return;
      }
      ws.onmessage = (ev) => {
        try {
          const e = parseForceOrder(JSON.parse(ev.data));
          if (e) buf.current.push(e);
        } catch {
          /* not an order */
        }
      };
      ws.onclose = () => {
        if (!gone) retry = setTimeout(open, 5_000);
      };
      ws.onerror = () => ws?.close();
    };
    open();
    return () => {
      gone = true;
      clearInterval(flush);
      clearTimeout(retry);
      ws?.close();
    };
  }, [symbol, enabled]);
  return events;
}
