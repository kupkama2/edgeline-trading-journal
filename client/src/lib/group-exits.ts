// The caller supplies verified parent keys. An ambiguous or missing parent
// leaves the order in the list, even when another position has the same market.
export function groupExits<T extends { key: string; parent?: string }>(
  positions: T[], orders: T[], complete: boolean,
) {
  const unique = new Set<string>();
  const duplicate = new Set<string>();
  for (const p of positions) {
    if (unique.has(p.key)) duplicate.add(p.key);
    unique.add(p.key);
  }
  const exits = new Map<string, T[]>();
  const separate = orders.filter(o => {
    const key = o.parent;
    if (!complete || !key || !unique.has(key) || duplicate.has(key)) return true;
    const group = exits.get(key) ?? [];
    group.push(o);
    exits.set(key, group);
    return false;
  });
  return { exits, separate };
}
