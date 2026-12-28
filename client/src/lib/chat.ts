import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, apiUrl, queryClient } from "./queryClient";
import { TIMEFRAMES, type Timeframe } from "@shared/screener";

export interface ChatModel {
  id: string;
  label: string;
  note: string;
}

export type ChatEffort = "low" | "medium" | "high";

export interface ChatHome {
  enabled: boolean;
  models: ChatModel[];
  defaultModel: string | undefined;
  efforts: ChatEffort[];
  threads: { id: number; title: string; model: string | null; updatedAt: string }[];
  /** What the owner has told the model about themselves; sent with every question. */
  notes: string;
}

export interface ChatChart {
  coin: string;
  timeframe: Timeframe;
  levels: { price: number; label: string; kind?: "entry" | "stop" | "target" | "level" }[];
}

/** A show_chart call's input as the page draws it; null when it is not one. */
export function chartOf(name: string, input: any): ChatChart | null {
  if (name !== "show_chart" || !input || typeof input.coin !== "string") return null;
  const levels = Array.isArray(input.levels) ? input.levels.filter((l: any) => typeof l?.price === "number" && l.price > 0 && typeof l?.label === "string").slice(0, 8) : [];
  return { coin: input.coin, timeframe: (TIMEFRAMES as string[]).includes(input.timeframe) ? input.timeframe : "4h", levels };
}

export interface ChatSetup {
  coin: string;
  side: "long" | "short";
  ai: { entry: number; stop: number; target: number | null };
  /** His own trade, when the chat read it off a pasted picture. */
  mine?: { entry: number; stop: number; target: number | null };
}

export interface ChatBubble {
  role: "user" | "assistant";
  text: string;
  tools: string[];
  charts?: ChatChart[];
  /** Setups this answer ended with (suggest_setup): each can be put on the order ticket. Known for answers of this visit. */
  setups?: ChatSetup[];
  /** Orders and rules this answer set up (propose_orders), for him to arm. Known for answers of this visit. */
  proposals?: import("@shared/terminal-proposal").Proposal[];
  /** What this answer would do on the Propr account (propr_act), each with its button. Known for answers of this visit. */
  desk?: { id: string; act: import("@shared/propr-desk").DeskAct }[];
  at: string;
  model?: string;
  usage?: { input: number; output: number; cached: number };
}

export interface ChatThread {
  id: number;
  title: string;
  model: string | null;
  messages: ChatBubble[];
}

/** What the server says while a turn is on. */
export type ChatEvent =
  | { t: "thread"; id: number; title: string }
  | { t: "text"; d: string }
  | { t: "thinking"; d: string }
  | { t: "tool"; id?: string; name: string; input: unknown }
  | { t: "tool_done"; id?: string; name: string; ok: boolean }
  | { t: "done"; model: string; usage: { input: number; output: number; cached: number }; note?: string }
  | { t: "error"; message: string };

export function useChatHome() {
  return useQuery<ChatHome>({ queryKey: ["/api/chat"] });
}

export function useChatThread(id: number | null) {
  return useQuery<ChatThread>({ queryKey: ["/api/chat/threads", String(id)], enabled: id != null });
}

export function useSaveChatNotes() {
  return useMutation({
    mutationFn: async (notes: string) => (await apiRequest("PUT", "/api/chat/notes", { notes })).json() as Promise<{ notes: string }>,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["/api/chat"], exact: true }),
  });
}

export function useDeleteChatThread() {
  return useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/chat/threads/${id}`)).json(),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["/api/chat"] }),
  });
}

/**
 * Send a message and read the answer as it is written. The reply is a
 * stream of events on the request itself; each is handed to `onEvent` as
 * it arrives. Resolves when the stream ends; aborting the signal stops the
 * model too.
 */
export async function streamChat(body: { threadId: number | null; model: string; effort: ChatEffort; message: string; screen?: { text: string; image: { media: "image/jpeg" | "image/png"; data: string } | null } | null; images?: { media: "image/jpeg" | "image/png"; data: string }[] }, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(apiUrl("/api/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    credentials: "include",
    signal,
  });
  if (!res.ok || !res.body) {
    let message = `The server answered ${res.status}.`;
    try {
      message = (await res.json()).message ?? message;
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // Events are separated by a blank line; the last piece may be half an event.
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()) as ChatEvent);
        } catch {
          /* a line that is not an event */
        }
      }
    }
  }
}

/** The tools' names as a person would say them. */
export const TOOL_LABEL: Record<string, string> = {
  screener_overview: "Reading the screener",
  screener_coin: "Reading the coin",
  screener_track_record: "Checking the flags' record",
  open_positions: "Reading open positions",
  alerts: "Reading alerts",
  set_alerts: "Setting alerts",
  remove_alerts: "Removing alerts",
  trades: "Reading trades",
  trade_detail: "Reading a trade",
  trading_stats: "Working out the statistics",
  upcoming_events: "Checking the calendar",
  price_candles: "Reading the candles",
  show_chart: "Drawing a chart",
  coach_rules: "Reading the coaches' rules",
  suggest_setup: "Drawing its version on the chart",
  draw_on_chart: "Drawing on your chart",
  propose_orders: "Setting up the orders for you to arm",
  coach_trade: "Reading the coach's call",
  edit_coach_trade: "Saving your correction",
  coach_sizes: "Reading the coaches' sizes",
  coach_hyperliquid: "Reading the coaches' trades on Hyperliquid",
  propr_account: "Reading the Propr account",
  propr_act: "Setting it up for you to press",
  web_search: "Searching the web",
  trading_brain_search: "Searching the trading brain",
  trading_brain_read: "Reading the trading brain",
};

/** The candles of a chart the model drew: read as its own tools read them, so BTC is there too. */
export function useChatCandles(coin: string, tf: Timeframe) {
  return useQuery<{ price: { t: number; o: number; h: number; l: number; c: number; v: number }[] }>({
    queryKey: ["/api/chat/candles", coin, tf],
    queryFn: async () => (await apiRequest("GET", `/api/chat/candles?coin=${encodeURIComponent(coin)}&tf=${tf}`)).json(),
    staleTime: 60_000,
    retry: false,
  });
}
