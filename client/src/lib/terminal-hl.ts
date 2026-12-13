/** The Terminal on Hyperliquid: what the page asks the server (server/terminal-hl.ts). */
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";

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
};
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
    mutationFn: (v: { act: "cancel" | "pause" | "resume"; tradeId: number } | { act: "move"; tradeId: number; kind: "entry" | "stop" | "target"; price: number }) => {
      const { act, ...body } = v;
      return post(act, { ...body, confirm: true });
    },
    onSuccess: after,
    // A refused move can still have changed the trade (left paused): read it again either way.
    onError: after,
  });
