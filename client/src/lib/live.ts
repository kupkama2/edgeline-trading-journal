import { useEffect } from "react";
import { apiRequest, queryClient } from "./queryClient";
import { invalidateTrades } from "./data";
import { invalidateScreener } from "./screener";
import { invalidateFollowed } from "./sigil";
import { doubtSheet, invalidateCallSheet } from "./call-sheet";
import { keepEventLine } from "./event-line";
import { patchTradeList, readTradesWord } from "@shared/trade-patch";
import type { TradeWithTags } from "@shared/schema";

const TRADES = ["/api/trades"];
const listState = () => queryClient.getQueryState<TradeWithTags[]>(TRADES);
const listBusy = () => queryClient.isFetching({ queryKey: TRADES, exact: true }) > 0;

/**
 * A "trades" word applied to the list already on the page.
 *
 * When the word names its trades, each is read alone and put into the list
 * (shared/trade-patch.ts): a tab used to download the whole journal every
 * time the tracker moved a stop. Anything in doubt reads the whole list, as
 * every word used to: no names, a list not loaded yet or being read right
 * now, a row that cannot be fetched, or a list that changed while the row
 * was on its way (the row could be older than what is now there).
 * Returns whether the whole list was asked for instead.
 */
export async function applyTradesWord(data: string | null | undefined): Promise<boolean> {
  const word = readTradesWord(data);
  const whole = () => {
    void invalidateTrades();
    return true;
  };
  if (!word) return whole();
  // What hangs under one trade (its screenshots) is read again only for the trades the word names: a stop moved on
  // one trade used to re-download the screenshots of whichever trade was open.
  const named = new Set<unknown>([...word.ids, ...word.gone]);
  void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "/api/trades" && q.queryKey.length > 1 && named.has(q.queryKey[1]) });
  if (!listState()?.data || listBusy()) return whole();
  for (const id of word.gone) queryClient.setQueryData<TradeWithTags[]>(TRADES, (old) => (old ? patchTradeList(old, id, null) : old));
  for (const id of word.ids) {
    const before = listState()?.dataUpdatedAt;
    let row: TradeWithTags;
    try {
      row = (await (await apiRequest("GET", `/api/trades/${id}`)).json()) as TradeWithTags;
    } catch {
      // Not there, or not reachable: the list itself says what is true.
      return whole();
    }
    if (!row || row.id !== id || listBusy() || listState()?.dataUpdatedAt !== before) return whole();
    queryClient.setQueryData<TradeWithTags[]>(TRADES, (old) => (old ? patchTradeList(old, id, row) : old));
  }
  return false;
}

/**
 * The page kept current without a refresh.
 *
 * One long-lived connection to /api/events; the server says "trades" when
 * anything wrote to the record — a position the tracker found, a stop
 * moved, a fill — and "settings" when a relay came or went. Each word is a
 * cue to ask for that data again; nothing is pushed but the cue, and for the
 * trades, which trade it was about. A line that was lost is opened again
 * (lib/event-line.ts), and everything it speaks of is read once more: a word
 * said in the gap is never repeated.
 */
export function useLiveUpdates(): void {
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    // One word at a time, in the order they came: two rows read at once could land in the wrong order.
    let chain: Promise<unknown> = Promise.resolve();
    const trades = (e?: MessageEvent) => {
      chain = chain.then(() => applyTradesWord(e?.data)).catch(() => void invalidateTrades());
      void queryClient.invalidateQueries({ queryKey: ["/api/terminal/trades"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/marks"] });
    };
    const settings = () => void queryClient.invalidateQueries({ queryKey: ["/api/account-settings"] });
    const genOf = (e: Event): number | undefined => {
      try {
        const g = JSON.parse((e as MessageEvent).data)?.gen;
        return typeof g === "number" ? g : undefined;
      } catch {
        return undefined;
      }
    };
    return keepEventLine(
      (es) => {
        es.addEventListener("trades", trades);
        es.addEventListener("settings", settings);
        es.addEventListener("screener", invalidateScreener);
        es.addEventListener("sigil", invalidateFollowed);
        es.addEventListener("callsheet", (e) => invalidateCallSheet(false, genOf(e)));
        es.addEventListener("callsheetprices", (e) => invalidateCallSheet(true, genOf(e)));
      },
      () => {
        trades();
        settings();
        invalidateScreener();
        invalidateFollowed();
        // Whatever was said while the line was down was not heard: the whole sheet, not what changed since.
        doubtSheet();
        invalidateCallSheet(false);
        invalidateCallSheet(true);
      },
    );
  }, []);
}
