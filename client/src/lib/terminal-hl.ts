/** The Terminal on Hyperliquid: what the page asks the server (server/terminal-hl.ts). */
import type { EntryContext } from "@shared/entry-context";
import type { AlertFeed } from "@shared/telegram-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import { toast } from "@/hooks/use-toast";
import { onOwnitLinkLost, ownitMovesEntry, ownitMovesExits, ownitReduces, sendOwnitEntry, sendOwnitExits, sendOwnitReduce, type OwnitResult } from "./ownit-bridge";

export interface HlStatus {
  maxRisk: number;
  accounts: { name: string; wallet: string; canTrade: boolean; agent: string | null; sealedButUnreadable: boolean }[];
}
export interface HlPlanIn {
  account: string;
  coin: string;
  long: boolean;
  entry: number;
  stop: number;
  target: number | null;
  risk: number;
}
export interface HlPreview {
  coin: string;
  entry: number;
  stop: number;
  target: number | null;
  size: number;
  loss: number;
  gain: number | null;
  notional: number;
  problems: string[];
}

const STATUS = ["/api/terminal/hl/status"];
export const useHlStatus = () => useQuery<HlStatus>({ queryKey: STATUS, staleTime: 60_000, retry: false });

const after = () => {
  void queryClient.invalidateQueries({ queryKey: ["/api/trades"] });
  void queryClient.invalidateQueries({ queryKey: STATUS });
  void queryClient.invalidateQueries({ queryKey: ["/api/terminal/hl/exits"] });
  void queryClient.invalidateQueries({ queryKey: ["/api/terminal/log"] });
};

/** An open position's take-profits: the master (takes the rest) and each partial with its share of the size now. */
export interface HlExits {
  size: number;
  long?: boolean;
  master: number | null;
  partials: { oid: number; price: number; size: number; pct: number }[];
  /** Partial stops: each closes a share at its own price. */
  stops?: { oid: number; price: number; size: number; pct: number }[];
}
export const useHlExits = (account: string | null, coin: string, on: boolean) =>
  useQuery<HlExits>({
    queryKey: ["/api/terminal/hl/exits", account, coin],
    queryFn: async () => (await apiRequest("GET", `/api/terminal/hl/exits?account=${encodeURIComponent(account!)}&coin=${encodeURIComponent(coin)}`)).json(),
    enabled: on && !!account,
    refetchInterval: 15_000,
  });
/** What Ownit did with a change made here. Nothing is said when Ownit has no such trade. */
const said = (r: OwnitResult & { none?: boolean }) => {
  if (r.none) return;
  toast({ title: r.ok ? "Ownit" : "Ownit: not done", description: r.text, variant: r.ok ? undefined : "destructive" });
};
type OnVenue = { coin?: string; long?: boolean; wasEntry?: number | null } | undefined;
/**
 * A change made on Hyperliquid is made on Ownit too, when the add-on that can do it is on the page: a stop or
 * target (0.18) on every Ownit order of that market and side, a waiting entry (0.19) by cancel and place again.
 * The entry goes first, one at a time: both work the same Ownit page. What happened there is said in a toast.
 */
export async function mirrorOnOwnit(out: OnVenue, levels: Partial<Record<"entry" | "stop" | "target", number>>) {
  if (!out?.coin || typeof out.long !== "boolean") return;
  if (levels.entry != null && out.wasEntry != null && ownitMovesEntry()) said(await sendOwnitEntry({ symbol: out.coin, isLong: out.long, from: String(out.wasEntry), to: String(levels.entry) }));
  if (!ownitMovesExits() || (levels.stop == null && levels.target == null)) return;
  const sl = levels.stop != null ? String(levels.stop) : null;
  const tp = levels.target != null ? String(levels.target) : null;
  said(await sendOwnitExits({ symbol: out.coin, isLong: out.long, sl, tp }));
}
/** A share closed now, or a new partial take-profit, taken off the Ownit position too (0.19). */
export async function reduceOnOwnit(out: OnVenue, pct: number, price: number | null) {
  if (!ownitReduces() || !out?.coin || typeof out.long !== "boolean") return;
  said(await sendOwnitReduce({ symbol: out.coin, isLong: out.long, pct, price: price != null ? String(price) : null }));
}
// Until the page is reloaded nothing reaches Ownit, and a change made here would be made on Hyperliquid alone.
onOwnitLinkLost(() => toast({ title: "Ownit add-on reloaded", description: "Reload this page to reach Ownit again.", variant: "destructive", duration: 60_000 }));
const post = async (path: string, body: unknown) => (await apiRequest("POST", `/api/terminal/hl/${path}`, body)).json();

/** What the plan would send, at the venue's rounding. Asked again whenever a number changes; sends nothing. */
export function useHlPreview(plan: HlPlanIn | null) {
  return useQuery<HlPreview>({
    queryKey: ["/api/terminal/hl/preview", plan],
    enabled: !!plan,
    staleTime: 30_000,
    retry: false,
    placeholderData: (prev: unknown) => prev as any,
    queryFn: () => post("preview", plan),
  });
}
export const useHlKey = () => useMutation({ mutationFn: (v: { account: string; key: string | null }) => post("key", v), onSuccess: after });
/** Every one of these is sent only from the page's confirm click, which is what `confirm: true` says. */
export const useHlSend = () => useMutation({ mutationFn: (v: HlPlanIn & { context?: EntryContext | null }) => post("send", { ...v, confirm: true }), onSuccess: after });
export const useHlAct = () =>
  useMutation({
    mutationFn: (
      v:
        | { act: "cancel" | "pause" | "resume"; tradeId: number }
        | { act: "move"; tradeId: number; kind: "entry" | "stop" | "target"; price: number }
        | { act: "move"; tradeId: number; levels: Partial<Record<"entry" | "stop" | "target", number>> }
        | { act: "close"; tradeId: number; pct: number }
        | { act: "tp"; tradeId: number; price: number; pct: number; oid?: number }
        | { act: "tp-cancel"; tradeId: number; oid: number }
        | { act: "sl"; tradeId: number; price: number; pct: number; oid?: number }
        | { act: "sl-cancel"; tradeId: number; oid: number },
    ) => {
      const { act, ...body } = v;
      return post(act, { ...body, confirm: true });
    },
    onSuccess: (out: any, v) => {
      after();
      if (v.act === "move") void mirrorOnOwnit(out, "levels" in v ? v.levels : { [v.kind]: v.price });
      else if (v.act === "close") void reduceOnOwnit(out, v.pct, null);
      // A new partial only: one changed here (with its id) has no twin that could be found on Ownit.
      else if (v.act === "tp" && v.oid == null) void reduceOnOwnit(out, v.pct, out?.price ?? v.price);
    },
    // A refused move can still have changed the trade (left paused): read it again either way.
    onError: after,
  });

/* ------------------------------ price alerts ------------------------------ */

export interface PriceAlertRow {
  id: number;
  coin: string;
  /** Where the market is charted from, and so whose price is watched. */
  feed: AlertFeed;
  price: number;
  side: "above" | "below";
  text: string;
  /** Waits for a candle of this timeframe to close past the price. */
  closeTf?: string | null;
  tradeId?: number | null;
}
const ALERTS = ["/api/terminal/alerts"];
export const usePriceAlerts = () => useQuery<{ telegram: boolean; alerts: PriceAlertRow[] }>({ queryKey: ALERTS, refetchInterval: 60_000 });
const alertsChanged = () => void queryClient.invalidateQueries({ queryKey: ALERTS });
export const useAddAlert = () =>
  useMutation({ mutationFn: async (v: { coin: string; feed?: AlertFeed; price: number; last: number; text: string }) => (await apiRequest("POST", "/api/terminal/alerts", v)).json(), onSuccess: alertsChanged });
export const useRemoveAlert = () => useMutation({ mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/terminal/alerts/${id}`)).json(), onSuccess: alertsChanged });
