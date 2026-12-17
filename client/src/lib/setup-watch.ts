/** The setup watchlist: what the page asks the server (server/setup-watch.ts). The watch itself is in shared/setup-watch.ts. */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { WatchParams, WatchState, WatchStatus } from "@shared/setup-watch";
import { apiRequest, queryClient } from "./queryClient";

export interface WatchView {
  id: number;
  userId: number;
  coin: string;
  params: WatchParams;
  state: WatchState;
  status: WatchStatus;
  note: string;
  createdAt: string;
  endedAt: string | null;
  /** "watch · long 0.786" */
  name: string;
}
export interface WatchesResponse {
  telegram: boolean;
  watches: WatchView[];
  missed: { forgone: number; avoided: number; net: number; count: number };
  mids: Record<string, number>;
}

const KEY = ["/api/terminal/watches"];
/** Read every 20 s: the level moves with the leg on the server, and the chart's box follows it. */
export const useWatches = () => useQuery<WatchesResponse>({ queryKey: KEY, refetchInterval: 20_000 });
const changed = () => void queryClient.invalidateQueries({ queryKey: KEY });

export interface NewWatch {
  coin: string;
  long: boolean;
  kind: "fib" | "level";
  ratio?: number;
  fibId?: number | null;
  a?: { t: number; p: number } | null;
  b?: { t: number; p: number } | null;
  price?: number | null;
  stop?: number | null;
  target?: number | null;
  nearR?: number;
  hours?: number;
  note?: string;
}
export const useCreateWatch = () => useMutation({ mutationFn: async (body: NewWatch) => (await apiRequest("POST", "/api/terminal/watches", body)).json() as Promise<{ id: number }>, onSuccess: changed });
export const usePatchWatch = () =>
  useMutation({ mutationFn: async ({ id, ...body }: { id: number; hours?: number; nearR?: number; note?: string }) => (await apiRequest("PATCH", `/api/terminal/watches/${id}`, body)).json(), onSuccess: changed });
export const useStopWatch = () => useMutation({ mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/terminal/watches/${id}`)).json(), onSuccess: changed });
