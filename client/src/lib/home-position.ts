type Prices = { average?: number; price: number | null; entry?: number | null; pending?: boolean; stop?: number | null; target?: number | null; opened?: number };
const valid = (p?: number | null) => p != null && Number.isFinite(p) && p > 0 ? p : null;

export function homePosition(row: Prices, order: boolean) {
  // A protective order's price is its trigger, never the filled entry.
  const entry = valid(order && !row.pending ? row.entry : row.average ?? row.price);
  if (entry == null) return null;
  const from = row.opened && Number.isFinite(row.opened) ? Math.floor(row.opened / 1000) : null;
  return { entry, stop: valid(row.stop), target: valid(row.target), whole: true,
    from: from ?? 0, ahead: !!row.pending, latest: from == null };
}
