/**
 * Where a trade is on: Hyperliquid (a venue sync wrote it), Ownit (a ticket went there from this browser; Ownit
 * reports nothing back, so that send is the only record), or both. One letter each, named on hover.
 */
import { scopedKey } from "@/lib/scoped-storage";
import { mergeSends, sendsFromLog, twinOf, type OwnitSend } from "@shared/ownit-sends";

export const SEND_LOG_KEY = "edgeline.terminal.send-log.v1";
export const OWNIT_SENDS_KEY = "edgeline.terminal.ownit-sends.v1";

const list = (key: string): any[] => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(key)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** What went to Ownit from this browser. */
export function readOwnitSends(): OwnitSend[] {
  const stored = list(OWNIT_SENDS_KEY).filter((e) => e && typeof e.at === "string" && typeof e.coin === "string");
  const log = list(SEND_LOG_KEY).filter((e) => e && typeof e.at === "string" && Array.isArray(e.results));
  return mergeSends(stored, sendsFromLog(log));
}

export type Venue = "H" | "O";

interface Placed {
  id: number;
  symbol: string;
  direction: string;
  entryPrice: number;
  entryTime: string;
  externalId?: string | null;
  account?: string | null;
}

/** The venues a trade is on, as far as this browser can know. */
export function venuesOf(t: Placed, sends: OwnitSend[]): Venue[] {
  const ext = t.externalId ?? "";
  const hl = ext.startsWith("hl:") || /hyperliquid/i.test(t.account ?? "");
  const coin = ext.startsWith("hl:") && ext.lastIndexOf(":") > 3 ? ext.slice(3, ext.lastIndexOf(":")) : t.symbol;
  const ownit = /ownit/i.test(t.account ?? "") || !!twinOf(t, coin, sends) || sends.some((s) => s.tradeId === t.id);
  return [...(hl ? (["H"] as const) : []), ...(ownit ? (["O"] as const) : [])];
}

/** A venue's mark: one letter in a chip, named on hover. */
export const VenueMark = ({ mark, size = null }: { mark: Venue; size?: number | null }) => (
  <span className="inline-flex items-center gap-1" title={mark === "H" ? "Hyperliquid" : "Ownit: as sent from here"}>
    <span className="grid h-3.5 w-3.5 place-items-center rounded-sm bg-secondary text-[9px] font-semibold leading-none text-foreground">{mark}</span>
    {size != null && size > 0 && <span className="tabular-nums">{Number(size.toPrecision(4))}</span>}
  </span>
);

export const VenueMarks = ({ venues }: { venues: Venue[] }) =>
  venues.length ? (
    <span className="inline-flex shrink-0 items-center gap-0.5" data-testid="venue-marks">
      {venues.map((v) => (
        <VenueMark key={v} mark={v} />
      ))}
    </span>
  ) : null;
