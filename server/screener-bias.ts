/**
 * The day's bias for the markets the session is traded around: BTC and
 * ETH, the stock indices the venue lists, and the metals.
 *
 * Read from each market's daily candles (shared/bias.ts). The candles are
 * the ones the screener's run stored, where the run read the market; a
 * market it did not read (a crypto run, an old one, or the market under the
 * volume line) is asked of the venue directly, daily bars only, and kept
 * for a quarter of an hour. So the panel does not depend on the screener's
 * settings, and opening the page does not start a run.
 *
 * Whoever asks says where those reads wait in the venue's queue. A page
 * someone has open reads beside the charts: behind a run, which keeps the
 * background's share of the minute full, the panel waited the best part of
 * a minute for each market.
 */
import { dailyBias, type DailyBias } from "@shared/bias";
import { parseScreenerCandles, type ScreenerCandle } from "@shared/screener";
import { benchmarkLabel, isMetal, pickIndexBenchmarks } from "@shared/sectors";
import { hlInfo, type Lane } from "./hyperliquid";
import { Turn } from "./read-turn";
import { latestScreenerRun, measuredSeries, storedSeries } from "./screener";

const DAY_MS = 86400_000;
const HOUR_MS = 3600_000;
const KEEP_MS = 15 * 60_000;
const sameDay = (a: number, b: number) => Math.floor(a / DAY_MS) === Math.floor(b / DAY_MS);
/** Asked for when the run read none of its kind: the venue's most traded index and metal markets. */
const FALLBACK = { indices: ["xyz:SP500", "xyz:XYZ100"], metals: ["xyz:GOLD", "xyz:SILVER"] };

export interface BiasMarket {
  coin: string;
  label: string;
  group: "Crypto" | "TradFi" | "Metals";
  /** Null when the market's candles could not be had, with the reason. */
  bias: DailyBias | null;
  error: string | null;
}

export interface BiasBoard {
  at: string;
  markets: BiasMarket[];
}

/** How long a board the venue cut short stands: long enough that an outage is not asked again and again, short enough that the panel fills soon after it. */
const CUT_KEEP_MS = 60_000;

const asked = new Map<string, { at: number; daily: ScreenerCandle[] }>();

/** `turn`: the board's place in the venue's queue, or null to ask it for nothing. `refused`: the refusal that ended this board's asking. */
async function dailyOf(coin: string, to: number, turn: Turn | null, refused: unknown): Promise<ScreenerCandle[]> {
  const raw = await storedSeries(coin);
  const days = measuredSeries(raw, to)["1d"];
  // Only what this hour's update read, and only once it holds a bar of today: the last bar is read as today's, and
  // from an older store it is another day as far as that day had gone.
  if (days.length >= 6 && (raw["1h"].at(-1)?.t ?? 0) >= Math.floor(to / HOUR_MS) * HOUR_MS && sameDay(days[days.length - 1].t, to)) return days;
  const hit = asked.get(coin);
  if (hit && Date.now() - hit.at < KEEP_MS && sameDay(hit.at, to)) return hit.daily;
  // A visitor's look asks the venue for nothing: what was read today, or no reading.
  if (!turn) {
    if (hit && sameDay(hit.at, to)) return hit.daily;
    throw new Error("Not read today");
  }
  if (refused) throw refused;
  const now = Date.now();
  const read = await hlInfo({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: now - 120 * DAY_MS, endTime: now } }, 20_000, { lane: turn });
  const daily = parseScreenerCandles(read);
  asked.set(coin, { at: now, daily });
  return daily;
}

const metalName = (coin: string) => {
  const n = coin.slice(coin.indexOf(":") + 1).toUpperCase();
  return n.charAt(0) + n.slice(1).toLowerCase();
};

let board: { at: number; keep: number; runId: number | null; value: BiasBoard } | null = null;
/** The one board being read from the venue, for all who wait for it, and its place in the queue. */
let reading: { at: number; turn: Turn; value: Promise<BiasBoard> } | null = null;

/** `lane`: where the reads asked of the venue wait. Behind everything unless the caller is a page someone is looking at. */
export async function biasBoard(opts: { askVenue?: boolean; lane?: Lane } = {}): Promise<BiasBoard> {
  const askVenue = opts.askVenue !== false;
  const run = await latestScreenerRun();
  if (board && Date.now() - board.at < board.keep && sameDay(board.at, Date.now()) && board.runId === (run?.id ?? null)) return board.value;
  // A visitor sees the owner's last full board of the day, whichever run it was read beside.
  if (!askVenue && board && sameDay(board.at, Date.now())) return board.value;
  if (!askVenue) return (await readBoard(run, null)).value;
  const turn = new Turn(opts.lane ?? "background");
  // The page open twice does not ask twice: one board for all, read where the most urgent of them would.
  if (reading && sameDay(reading.at, Date.now())) {
    reading.turn.join(turn);
    return reading.value;
  }
  const value = readBoard(run, turn)
    .then((done) => {
      // Only a board that asked is kept: a visitor's partial one must not stand in for the owner's.
      board = { at: Date.now(), keep: done.cut ? CUT_KEEP_MS : KEEP_MS, runId: run?.id ?? null, value: done.value };
      return done.value;
    })
    .finally(() => {
      if (reading === mine) reading = null;
    });
  const mine = (reading = { at: Date.now(), turn, value });
  return value;
}

/** `cut`: the venue refused a read for good (429), and was asked for none of the rest. */
async function readBoard(run: Awaited<ReturnType<typeof latestScreenerRun>>, turn: Turn | null): Promise<{ value: BiasBoard; cut: boolean }> {
  const rows = (run?.rows ?? []).filter((r) => !r.error);
  const picks = pickIndexBenchmarks(rows.map((r) => ({ coin: r.coin, volume: r.volume24h })));
  const indices = [picks.main, picks.other].filter((c): c is string => !!c);
  const metals = rows
    .filter((r) => isMetal(r.coin))
    .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0))
    .slice(0, 3)
    .map((r) => r.coin);
  const list: { coin: string; label: string; group: BiasMarket["group"] }[] = [
    { coin: "BTC", label: "BTC", group: "Crypto" },
    { coin: "ETH", label: "ETH", group: "Crypto" },
    ...(indices.length ? indices : FALLBACK.indices).map((coin) => ({ coin, label: benchmarkLabel(coin), group: "TradFi" as const })),
    ...(metals.length ? metals : FALLBACK.metals).map((coin) => ({ coin, label: metalName(coin), group: "Metals" as const })),
  ];
  const to = Date.now();
  const markets: BiasMarket[] = [];
  let refused: unknown = null;
  // One after another: the ones asked of the venue share its request allowance with everything else.
  for (const m of list) {
    try {
      const daily = await dailyOf(m.coin, to, turn, refused);
      const bias = dailyBias(daily);
      markets.push({ ...m, bias, error: bias ? null : "Too few daily candles to read a bias from" });
    } catch (err: any) {
      if (err?.status === 429) refused = err;
      markets.push({ ...m, bias: null, error: String(err?.message ?? err).slice(0, 140) });
    }
  }
  return { value: { at: new Date(to).toISOString(), markets }, cut: refused !== null };
}
