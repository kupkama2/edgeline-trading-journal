/** The markets a typed name could mean, the closest first. */
export type Listed = { name: string; venue: string };

const short = (n: string) => n.toUpperCase().replace(/^.*:/, "").replace(/USDT$/, "");

export function findMarkets(typed: string, all: readonly Listed[], most = 40): Listed[] {
  const q = typed.trim().toUpperCase();
  if (!q) return all.slice(0, most);
  const rank = (n: string) => (short(n) === q || n.toUpperCase() === q ? 0 : short(n).startsWith(q) || n.toUpperCase().startsWith(q) ? 1 : n.toUpperCase().includes(q) ? 2 : 3);
  return all
    .map((x) => ({ x, r: rank(x.name) }))
    .filter((x) => x.r < 3)
    .sort((a, b) => a.r - b.r)
    .slice(0, most)
    .map((x) => x.x);
}
