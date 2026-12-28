/** Mounted once, in the app: passes Propr's trades on to Ownit in the browser that was started in. */
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FollowTrade } from "@shared/ownit-follow";
import { useOwnitBridge } from "@/lib/ownit-bridge";
import { FOLLOW_URL, runFollow, runnerId } from "@/lib/ownit-runner";

interface FollowData {
  on: boolean;
  halted: string | null;
  note: string | null;
  runner: string | null;
  readAt: number | null;
  trades: FollowTrade[];
}
export const useFollow = (enabled = true) => useQuery<FollowData>({ queryKey: [FOLLOW_URL], refetchInterval: 20_000, enabled });
export const isRunning = (d?: FollowData) => !!d && (d.on || d.trades.some((t) => t.state !== "done"));

let problem: string | null = null;
const heard = new Set<() => void>();
const say = (x: string | null) => {
  problem = x;
  heard.forEach((f) => f());
};
export const ownitProblem = () => problem;
export const watchProblem = (f: () => void) => (heard.add(f), () => void heard.delete(f));

/** In the browser it was started in, and nowhere else, this keeps Ownit in step while any page of Edgeline is open. */
export default function OwnitRunner() {
  const bridge = useOwnitBridge();
  const { data } = useFollow(!!bridge?.read);
  // Read again with every answer: the first Start in this browser makes it.
  const id = runnerId();
  const go = !!id && !!bridge?.read && bridge.submit && data?.runner === id && isRunning(data);
  useEffect(() => {
    if (!go) return;
    const stop = new AbortController();
    void runFollow(id!, stop.signal, say);
    return () => {
      stop.abort();
      say(null);
    };
  }, [go, id]);
  return null;
}
