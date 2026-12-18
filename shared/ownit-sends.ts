/**
 * What was sent to Ownit from here. Ownit has no API and reports nothing back, so this is the only record of a
 * trade there: kept in the browser as each ticket goes out, and matched to the same trade on Hyperliquid.
 */
export interface OwnitSend {
  at: string;
  coin: string;
  long: boolean;
  entry: number;
  size: number | null;
  stop?: number | null;
  target?: number | null;
  /** The same ticket went to Hyperliquid too. */
  hl: boolean;
  /** The Hyperliquid trade it is the twin of, once found. */
  tradeId?: number | null;
  /** The following order's rule: its moves are passed on to Ownit while the Terminal is open. */
  pegRule?: number | null;
  /** An entry Ownit refused to move to. */
  pegFailed?: number | null;
}

interface LogRow {
  at: string;
  coin: string;
  long: boolean;
  entry: number;
  results: { venue: string; ok: boolean; text: string }[];
}

/** The sends an older log still holds: the size is read from what Ownit answered. */
export function sendsFromLog(log: LogRow[]): OwnitSend[] {
  return log.flatMap((r) => {
    const ow = r.results.find((x) => x.venue === "Ownit" && x.ok);
    if (!ow) return [];
    const m = /(?:placed|form filled,)\s+([\d.]+)/.exec(ow.text);
    return [{ at: r.at, coin: r.coin, long: r.long, entry: r.entry, size: m ? Number(m[1]) : null, hl: r.results.some((x) => x.venue === "HL" && x.ok) }];
  });
}

/** Stored sends first, then the log's that are not among them. */
export function mergeSends(stored: OwnitSend[], fromLog: OwnitSend[]): OwnitSend[] {
  const seen = new Set(stored.map((s) => s.at));
  return [...stored, ...fromLog.filter((s) => !seen.has(s.at))];
}

const NEAR_MS = 5 * 60_000;
/** The Ownit send that is this Hyperliquid trade's twin: bound to it already, the same market and side at its entry, or one sent to both venues within minutes of it. */
export function twinOf(t: { id: number; direction: string; entryPrice: number; entryTime: string }, coin: string, sends: OwnitSend[]): OwnitSend | null {
  const bound = sends.find((s) => s.tradeId === t.id);
  if (bound) return bound;
  const long = t.direction === "long";
  const at = Date.parse(t.entryTime);
  return (
    sends.find(
      (s) =>
        s.tradeId == null &&
        s.coin === coin &&
        s.long === long &&
        // The same entry is the same trade, whichever ticket it went out on; the clock alone only pairs one sent to both.
        (Math.abs(s.entry - t.entryPrice) <= Math.abs(t.entryPrice) * 5e-4 || (s.hl && Number.isFinite(at) && Math.abs(Date.parse(s.at) - at) < NEAR_MS)),
    ) ?? null
  );
}

/** Tickets that went to Ownit alone, for one market: nothing else on the page knows of them. */
export function ownitOnly(coin: string, sends: OwnitSend[]): OwnitSend[] {
  return sends.filter((s) => !s.hl && s.tradeId == null && s.coin === coin);
}
