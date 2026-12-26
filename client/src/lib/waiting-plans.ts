type Leg = {
  key: string; market: string; side: string; source: string; price: number | null; size: number | null;
  pending?: boolean; mark?: number; stop?: number | null; target?: number | null;
  tradeId?: string; groupId?: string; kind?: string; parent?: string;
};

// Only join orders with explicit ownership. A venue group can bridge an
// untagged exit to its entry, but never override conflicting trade IDs.
export function waitingPlans<T extends Leg>(orders: T[]) {
  const scope = (o: T, id: string) => JSON.stringify([o.market, o.side, id]);
  const owners = new Map<string, Set<string>>();
  for (const o of orders) {
    if (!o.groupId || !o.tradeId) continue;
    const k = scope(o, o.groupId);
    if (!owners.has(k)) owners.set(k, new Set());
    owners.get(k)!.add(o.tradeId);
  }
  const groups = new Map<string, T[]>();
  for (const o of orders) {
    const ids = o.groupId && owners.get(scope(o, o.groupId));
    const trade = o.tradeId || (ids && ids.size === 1 && [...ids][0]);
    const id = o.parent ? 'single:' + o.key : trade ? 'trade:' + trade : o.groupId ? 'group:' + o.groupId : 'single:' + o.key;
    const k = scope(o, id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(o);
  }
  const unmatched: T[] = [];
  const plans: (T & { entries:T[]; exits:T[] })[] = [];
  for (const [key, legs] of groups) {
    const entries = legs.filter(o => o.pending);
    if (!entries.length) { unmatched.push(...legs); continue; }
    const exits = legs.filter(o => !o.pending);
    const first = entries[0];
    const mark = first.mark;
    const gap = (o:T) => mark && o.price ? Math.abs(o.price - mark) : Infinity;
    const near = entries.reduce((a,b) => gap(b) < gap(a) ? b : a);
    const level = (kind:'stop'|'target') => {
      const px = exits.filter(o => o.kind === kind && (o.price ?? 0) > 0).map(o => o.price!);
      if (!px.length) return near[kind];
      return (first.side === 'short') === (kind === 'stop') ? Math.min(...px) : Math.max(...px);
    };
    const qty = entries.reduce((sum,e) => sum + (e.size ?? 0), 0);
    const average = entries.every(e => e.size && e.size > 0 && e.price && e.price > 0)
      ? entries.reduce((sum,e) => sum + e.price! * e.size!, 0) / qty : undefined;
    plans.push({...near, key, entries, exits, ...(entries.length > 1 ? { average } : {}), stop:level('stop'), target:level('target')});
  }
  return {plans, unmatched};
}

type RiskLeg = { price:number|null; size:number|null; multiplier?:number; stop?:number|null };
/** What is lost if every stop is hit, before costs. Null where that cannot be told: a leg with no stop, or a part no stop covers. */
export function stopRisk(row: RiskLeg & {side:string; entries?:RiskLeg[]; exits?:(RiskLeg & {kind?:string})[]}) {
  const stops = row.exits?.filter(o => o.kind?.startsWith('stop')) ?? [];
  const entries = row.entries ?? [row];
  const qty = entries.reduce((n,e) => n + (e.size ?? 0), 0);
  const covered = stops.reduce((sum,o) => sum + (o.size ?? 0), 0);
  if (stops.length && stops.every(o => o.size != null) && covered < qty * (1-1e-9)) return null;
  const away = (price: number, sl: number) => (row.side === 'short' ? -1 : 1) * (price - sl);
  if (stops.some(o => o.price !== stops[0].price)) {
    // Trades sharing one position, each with its own stop: exact when the stops together are the position, no more and no less.
    if (row.entries || covered > qty * (1+1e-9) || !row.price || !stops.every(o => o.size && o.price)) return null;
    return stops.reduce((sum,o) => sum + away(row.price!, o.price!) * o.size!, 0) * (row.multiplier ?? 1);
  }
  let risk = 0;
  for (const leg of entries) {
    const sl = stops.length ? stops[0].price : leg.stop;
    if (!sl || sl <= 0 || !leg.price || leg.price <= 0 || !leg.size || leg.size <= 0) return null;
    const loss = away(leg.price, sl);
    if (row.entries && loss < 0) return null;
    risk += loss * leg.size * (leg.multiplier ?? 1);
  }
  return Number.isFinite(risk) ? risk : null;
}

// A journal ladder can be represented by the venue book or its journal fallback.
export function waitingSetId(account?: string | null, setId?: string | null) {
  return setId?.trim() ? JSON.stringify(["set",account ?? "",setId]) : undefined;
}
