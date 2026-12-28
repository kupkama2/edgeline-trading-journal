/** Mounted once, in the app: passes Propr's trades on to Ownit in the browser that was started in. */
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useOwnitBridge } from "@/lib/ownit-bridge";
import type { OwnitShown } from "@/lib/ownit-rows";
import { FOLLOW_URL, runFollow, runnerId, runSeen } from "@/lib/ownit-runner";

interface FollowData extends OwnitShown {
  halted: string | null;
  note: string | null;
  runner: string | null;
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

/** In the browser it was started in, and nowhere else, this keeps Ownit in step while any page of Edgeline is open. While nothing is followed, what is on Ownit is only read, to be shown. */
export default function OwnitRunner() {
  const bridge = useOwnitBridge();
  const { data, refetch } = useFollow(!!bridge?.read);
  const last = useRef(0);
  last.current = data?.page?.at ?? 0;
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
  const idle = !!bridge?.read && !!data && !isRunning(data);
  useEffect(() => {
    if (!idle) return;
    const stop = new AbortController();
    void runSeen(stop.signal, () => last.current, () => void refetch());
    return () => stop.abort();
  }, [idle, refetch]);
  return null;
}
