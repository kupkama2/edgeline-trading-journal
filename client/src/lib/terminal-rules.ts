/** Terminal rules: what the page asks the server (server/terminal-rules.ts). The rules themselves are in shared/terminal-rules.ts. */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { FibState, PegSource, RuleKind, RuleStatus } from "@shared/terminal-rules";
import { apiRequest, queryClient } from "./queryClient";

export interface RuleView {
  id: number;
  kind: RuleKind;
  coin: string;
  tradeId: number | null;
  params: any;
  state: any;
  status: RuleStatus;
  note: string | null;
  createdAt: string;
  armedAt: string;
  firedAt: string | null;
  endedAt: string | null;
  /** The rule in one line, as the server words it. */
  line: string;
}

const RULES = ["/api/terminal/rules"];
/** Read every 20 s: a Fib that follows moves on the server, and the chart follows it. */
export const useRules = (enabled = true) => useQuery<{ telegram: boolean; rules: RuleView[] }>({ queryKey: RULES, enabled, refetchInterval: 20_000 });
const changed = () => {
  void queryClient.invalidateQueries({ queryKey: RULES });
  void queryClient.invalidateQueries({ queryKey: ["/api/trades"] });
};

/** The page's click is what `confirm: true` says: nothing is armed without one. */
export const useCreateRule = () =>
  useMutation({ mutationFn: async (body: Record<string, unknown>) => (await apiRequest("POST", "/api/terminal/rules", { ...body, confirm: true })).json() as Promise<{ id: number }>, onSuccess: changed, onError: changed });
export const usePatchFib = () =>
  useMutation({ mutationFn: async ({ id, ...body }: { id: number; a?: { t: number; p: number }; b?: { t: number; p: number }; follow?: boolean; until?: number }) => (await apiRequest("PATCH", `/api/terminal/rules/${id}`, body)).json(), onSuccess: changed });
export const useStopRule = () => useMutation({ mutationFn: async (id: number) => (await apiRequest("DELETE", `/api/terminal/rules/${id}`)).json(), onSuccess: changed });

/** Where a pegged order's level is now. Read again every 30 s while asked. */
export function usePegLevel(coin: string, source: PegSource | null) {
  return useQuery<{ level: number | null }>({
    queryKey: ["/api/terminal/rules/level", coin, source],
    enabled: !!source,
    refetchInterval: 30_000,
    retry: false,
    queryFn: async () => (await apiRequest("POST", "/api/terminal/rules/level", { coin, source })).json(),
  });
}

/** The live Fib rules of one market, by the drawing they copy. */
export const liveFibs = (rules: RuleView[] | undefined, coin: string) => (rules ?? []).filter((r) => r.kind === "fib" && r.status === "live" && r.coin === coin) as (RuleView & { state: FibState })[];
export const liveAlertsOf = (rules: RuleView[] | undefined, fibId: number) => (rules ?? []).filter((r) => r.kind === "fib_alert" && r.status === "live" && r.params?.fibId === fibId);

/** Join through the specific drawing on this market. A chart can hold several Fibs on the same leg. */
export function drawingAlerts(rules: RuleView[] | undefined, coin: string | undefined, drawing: string) {
  if (!coin) return [];
  const fib = liveFibs(rules,coin).find(r => r.params?.drawingId === drawing);
  return fib ? liveAlertsOf(rules,fib.id).filter(r => r.coin === coin) : [];
}

/** His Fib's own levels (as FIB_MAIN in chart-drawings, kept here so the ticket does not load the drawing layer). */
export const FIB_LEVELS = [0.382, 0.618, 0.66, 0.7275, 0.757, 0.786];
/** His alert choices on a Fib: the two pockets, and each of his levels. */
export const FIB_BANDS: { name: string; from: number; to: number }[] = [
  { name: "golden pocket", from: 0.618, to: 0.66 },
  { name: "deep pocket", from: 0.7275, to: 0.786 },
  ...[0.382, 0.5, 0.618, 0.66, 0.7275, 0.757, 0.786].map((c) => ({ name: String(c), from: c, to: c })),
];
export const sameBand = (r: { params: any }, b: { from: number; to: number }) => Math.min(r.params.from, r.params.to) === Math.min(b.from, b.to) && Math.max(r.params.from, r.params.to) === Math.max(b.from, b.to);
/** The level that counts as the retrace: the first one he chose to be told about (the shallowest), else his first level. */
export const untilOf = (bands: { from: number; to: number }[]) => (bands.length ? Math.min(...bands.map((b) => Math.min(b.from, b.to))) : 0.382);
