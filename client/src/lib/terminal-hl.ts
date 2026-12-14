/** The Terminal on Hyperliquid: what the page asks the server (server/terminal-hl.ts). */
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import { toast } from "@/hooks/use-toast";
import { ownitMovesExits, sendOwnitExits } from "./ownit-bridge";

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
/**
 * A stop or target moved on Hyperliquid moves on Ownit too, when the add-on that can do it (0.18) is on the page:
 * every Ownit order of that market and side. What happened there is said in a toast.
 */
function mirrorOnOwnit(out: { coin?: string; long?: boolean } | undefined, levels: Partial<Record<"entry" | "stop" | "target", number>>) {
  if (!ownitMovesExits() || !out?.coin || typeof out.long !== "boolean") return;
  if (levels.stop == null && levels.target == null) return;
  const sl = levels.stop != null ? String(levels.stop) : null;
  const tp = levels.target != null ? String(levels.target) : null;
  void sendOwnitExits({ symbol: out.coin, isLong: out.long, sl, tp }).then((r) =>
    toast({ title: r.ok ? "Ownit" : "Ownit: not all moved", description: r.text, variant: r.ok ? undefined : "destructive" }),
  );
}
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
export const useHlSend = () => useMutation({ mutationFn: (v: HlPlanIn) => post("send", { ...v, confirm: true }), onSuccess: after });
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
      if (v.act === "move") mirrorOnOwnit(out, "levels" in v ? v.levels : { [v.kind]: v.price });
    },
    // A refused move can still have changed the trade (left paused): read it again either way.
    onError: after,
  });

/* ------------------------------ price alerts ------------------------------ */

export interface PriceAlertRow {
  id: number;
  coin: string;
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
  useMutation({ mutationFn: async (v: { coin: string; price: number; last: number; text: string }) => (await apiRequest("POST", "/api/terminal/alerts", v)).json(), onSuccess: alertsChanged });
export const useRemoveAlert = () => useMutation({ mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/terminal/alerts/${id}`)).json(), onSuccess: alertsChanged });
export const useTestTelegram = () => useMutation({ mutationFn: async () => (await apiRequest("POST", "/api/terminal/alerts/test")).json() });
