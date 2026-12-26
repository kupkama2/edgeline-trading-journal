import { useQuery } from "@tanstack/react-query";

/** One read for all resting Propr orders, using the execution coin even for mapped futures. */
export function useOrderMids(coins: string[]) {
  const keys = [...new Set(coins)].sort().join(",");
  const q = useQuery<{ last: Record<string, number> }>({
    queryKey: ["/api/call-sheet/last?coins=" + encodeURIComponent(keys)],
    enabled: !!keys,
    refetchInterval: 15_000,
    retry: false,
  });
  return keys && !q.isError ? q.data?.last ?? {} : {};
}
