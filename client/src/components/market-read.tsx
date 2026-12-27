import { useLayout } from "@/lib/layout";
import { structureRead } from "@shared/terminal-inspection";
/**
 * Market Read on the terminal's chart: the owner's TradingView table, in the
 * chart's corner, laid out as it is there. A tile per timeframe (arrow and
 * score; orange up, blue down, fuller the stronger, dark and ↔ while that
 * timeframe is in a range) with trend / range / weak and its marks under it,
 * then Scalp, Intraday and Swing, what they add up to, and how much of a
 * normal day's range is used.
 *
 * It is worked with, not only read: a click on a tile puts the chart on that
 * timeframe, and resting the mouse on a tile draws what that reading rests
 * on (its three averages, its last swing high and low) as lines on the chart.
 * The table is dragged anywhere over the chart and sized from its corner;
 * where it sits and how big it is are kept in this browser.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Pin } from "lucide-react";
import { fetchTerminalPage, notificationsAllowed, useTerminalCandles, type Candle, type Feed } from "@/lib/terminal";
import { scopedKey } from "@/lib/scoped-storage";
import { useTakenIn } from "@/lib/kept";
import { tfMs } from "@/lib/timeframes";
import { advice, higherOf, maContext, maCurves, realizedVol, volState, weeklyCurves, type MaCurve } from "@shared/market-read-context";
import { dailyAtrLevels, structureMAs, trendBand, type BandPoint } from "@shared/indicators";
import { horizons, readArrow, readTimeframe, weeklyBars, type TfRead } from "@shared/market-read";
import type { ContextLevel } from "@shared/terminal-levels";

const UP = "#FF9800";
const DOWN = "#4C8DFF";
const QUIET = "#787B86";
const PANEL = [0x1e, 0x22, 0x2d];
const NEUTRAL = [0x3a, 0x3f, 0x4b];
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** A colour blended into the panel: solid, so nothing behind the table shows through. */
const mix = (c: number[], k: number) => `rgb(${c.map((v, i) => Math.round(v * k + PANEL[i] * (1 - k))).join(", ")})`;
/** A tile's fill: the stronger the score, the fuller the colour. */
const fill = (s: number) => {
  const a = Math.min(Math.abs(s), 100) / 100;
  return a < 0.1 ? mix(NEUTRAL, 0.9) : mix(rgb(s > 0 ? UP : DOWN), 0.18 + 0.52 * a);
};
/** The faint tint of the line under a tile. */
const under = (s: number) => (Math.abs(s) < 10 ? mix(PANEL, 1) : mix(rgb(s > 0 ? UP : DOWN), 0.04 + 0.1 * (Math.min(Math.abs(s), 100) / 100)));
const signed = (s: number) => `${s > 0 ? "+" : s < 0 ? "−" : ""}${Math.abs(Math.round(s))}`;
const side = (s: number) => (s >= 15 ? "▲" : s <= -15 ? "▼" : "→");
const kind = (r: TfRead) => (r.reg === 1 ? "trend" : r.reg === -1 ? "range" : "weak");

/** A directional score during chop can look like a trade signal. Keep it available on inspection. */
export function tileText(r: Pick<TfRead, "reg" | "rpos" | "score">, inspecting = false) {
  if (r.reg !== -1) return readArrow(r.score) + " " + signed(r.score);
  return "↔ " + (inspecting ? signed(r.score) : r.rpos > 0.8 ? "high" : r.rpos < 0.2 ? "low" : "mid");
}

/** The tiles, lowest first, with the chart interval each one opens; the week has no chart of its own. */
const TILES = [
  ["5m", "5m"],
  ["15m", "15m"],
  ["1h", "1h"],
  ["4h", "4h"],
  ["1D", "1d"],
  ["1W", null],
] as const;
export type ReadInterval = NonNullable<(typeof TILES)[number][1]>;

/** The rows of the table that can be hidden, top to bottom. */
export const READ_ROWS = [
  ["advice", "What to do"],
  ["spark", "Score history in the tiles"],
  ["kinds", "Trend / range under the tiles"],
  ["horizons", "Scalp / Intraday / Swing"],
  ["mas", "MAs"],
  ["weekly", "Weekly band and cross"],
  ["atr", "ATR used"],
  ["vol", "Volatility"],
] as const;
export type ReadRow = (typeof READ_ROWS)[number][0];

/** Where the table sits (from the chart's top right corner) and how big it is drawn. */
interface Place {
  right: number;
  top: number;
  zoom: number;
}
const HOME: Place = { right: 84, top: 12, zoom: 1 };
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 1.6;
const PLACE_KEY = () => scopedKey("edgeline.terminal.market-read.place.v3");
/** The place pulled back inside the chart: never bigger than it, never off its edge. `w` and `h` are the table's own size at zoom 1. */
export const fitPlace = (p: Place, w: number, h: number, frameW: number, frameH: number): Place => {
  const ok = (v: number, d: number) => (Number.isFinite(v) ? v : d);
  let zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, ok(p.zoom, HOME.zoom)));
  if (w > 0 && h > 0 && frameW > 0 && frameH > 0) zoom = Math.max(0.3, Math.min(zoom, frameW / w, frameH / h));
  return { zoom, right: Math.max(0, Math.min(Math.max(0, frameW - w * zoom), ok(p.right, HOME.right))), top: Math.max(0, Math.min(Math.max(0, frameH - h * zoom), ok(p.top, HOME.top))) };
};
const readPlace = (): Place => {
  try {
    const v = JSON.parse(localStorage.getItem(PLACE_KEY()) ?? "{}");
    // On a phone, smaller until he sizes it himself: at its normal size it hides a third of the chart.
    const home = typeof window !== "undefined" && window.innerWidth < 640 ? Math.max(ZOOM_MIN, 0.6) : HOME.zoom;
    return { right: Number.isFinite(v.right) ? v.right : HOME.right, top: Number.isFinite(v.top) ? v.top : HOME.top, zoom: v.zoom >= ZOOM_MIN && v.zoom <= ZOOM_MAX ? v.zoom : home };
  } catch {
    return HOME;
  }
};
/** Back to the corner at its normal size: for the settings' reset. */
export const resetReadPlace = () => {
  try {
    localStorage.removeItem(PLACE_KEY());
  } catch {
    /* nothing kept */
  }
};

const mark = (above: boolean | null) => (above == null ? "·" : above ? "▲" : "▼");
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

/** What is drawn on the chart for the tile or row under the mouse, or the pinned one. */
export interface ReadOverlay {
  lines: ContextLevel[];
  /** Averages drawn as they moved, each on its own timeframe's bars: not a flat line at today's value. */
  curves?: (MaCurve & { fade?: number })[];
  /** That timeframe's band, with its bar length in ms and its name for the price scale. */
  band: { ms: number; points: BandPoint[]; label: string } | null;
}
export const NO_OVERLAY: ReadOverlay = { lines: [], band: null };
export function uniqueTracks(overlay: ReadOverlay): ReadOverlay {
  return {
    band: overlay.band,
    lines: [...new Map(overlay.lines.map(l => [l.title + "|" + l.price, l])).values()],
    curves: [...new Map(overlay.curves?.map(c => [c.ms + "|" + c.label, c])).values()],
  };
}
const TF_MS: Record<string, number> = { "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1D": 86_400_000, "1W": 604_800_000 };
const line = (price: number | null, title: string, color: string, dotted = false): ContextLevel[] =>
  price == null ? [] : [{ price, priceHigh: null, title, color, fade: 1, dashed: false, dotted, zone: false, box: false, src: "read" }];

/**
 * What a timeframe's reading rests on, as lines: its last swing high and low. Named with the timeframe unless it
 * is the chart's own (`pre` empty). Its structure MAs are curves (`trackCurves`).
 */
export function trackLines(tf: string, r: TfRead, _bars?: readonly { t: number; o: number; h: number; l: number; c: number }[] | null, own = false): ContextLevel[] {
  const pre = own ? "" : `${tf} `;
  return [...line(r.track.swingHigh, `${pre}swing high`, QUIET), ...line(r.track.swingLow, `${pre}swing low`, QUIET)];
}
/** A timeframe's structure MAs (100, "200", 300) as they moved over its bars. */
export function trackCurves(tf: string, bars: readonly { t: number; o: number; h: number; l: number; c: number }[] | null | undefined, own = false): MaCurve[] {
  if (!bars?.length || !(tf in TF_MS)) return [];
  const pre = own ? "" : `${tf} `;
  const pts = structureMAs(bars as any, null);
  const ms = TF_MS[tf];
  return (
    [
      ["ma100", "MA100", false],
      ["ma200", "MA200", true],
      ["ma300", "MA300", false],
    ] as const
  ).flatMap(([k, name, dotted]) => {
    const points = pts.map((p) => ({ t: p.t, v: p[k] })).filter((p) => Number.isFinite(p.v));
    return points.length ? [{ label: `${pre}${name}`, ms, dotted, points }] : [];
  });
}

/** A score's last hundred bars as a small line: where the number has come from. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="h-[10px]" />;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(5 - (Math.max(-100, Math.min(100, v)) / 100) * 4.5).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 100 10" preserveAspectRatio="none" className="block h-[10px] w-full" aria-hidden>
      <line x1="0" x2="100" y1="5" y2="5" stroke="#F2F3F5" strokeOpacity="0.18" strokeWidth="0.5" vectorEffect="non-scaling-stroke" />
      <polyline points={pts} fill="none" stroke="#F2F3F5" strokeOpacity="0.75" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const PIN_KEY = () => scopedKey("edgeline.terminal.market-read.pins.v2");
const HTF_KEY = () => scopedKey("edgeline.terminal.market-read.htf.v1");
const OPEN = "edgeline.terminal.market-read.open.v1";
const OPEN_KEY = () => scopedKey(OPEN);
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY()) === "1";
  } catch {
    return false;
  }
};
/** The chart each horizon opens: its lower timeframe. */
const HORIZON_IV = ["15m", "1h", "4h"] as const;

export const MarketRead = memo(function MarketRead({
  symbol,
  feed,
  interval,
  onInterval,
  onTrack,
  alerts,
  concealed,
  hidden,
  crypto,
}: {
  symbol: string | null;
  feed: Feed;
  /** The chart's timeframe: its tile is outlined. */
  interval: string;
  onInterval: (tf: ReadInterval) => void;
  /** The lines to draw while the mouse rests on a tile; empty when it leaves. */
  onTrack: (overlay: ReadOverlay) => void;
  /** Tell the desktop when a 1h, 4h or 1D tile changes between trend and range, or the three horizons line up. */
  alerts?: boolean;
  /** Rows switched off in the settings. */
  hidden?: ReadRow[];
  concealed?: boolean;
  /** A coin: the weekly 200 and the Mayer multiple are shown, and a year has 365 trading days. */
  crypto: boolean;
}) {
  const off = (row: ReadRow) => hidden?.includes(row) ?? false;
  // The tile or row under the mouse, and the tile whose band is kept on the chart.
  const [hover, setHover] = useState<string | null>(null);
  // Pinned timeframes: as many as wanted, each kept on the chart.
  const [pinned, setPinned] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(PIN_KEY()) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x in TF_MS) : [];
    } catch {
      return [];
    }
  });
  const pin = (tf: string) =>
    setPinned((was) => {
      const next = was.includes(tf) ? was.filter((x) => x !== tf) : [...was, tf];
      try {
        localStorage.setItem(PIN_KEY(), JSON.stringify(next));
      } catch {
        /* not kept */
      }
      return next;
    });
  // Every higher timeframe's MAs at once, faded by how far they are from price.
  const [htf, setHtfState] = useState(() => {
    try {
      return localStorage.getItem(HTF_KEY()) === "1";
    } catch {
      return false;
    }
  });
  const setHtf = (v: boolean) => {
    setHtfState(v);
    try {
      localStorage.setItem(HTF_KEY(), v ? "1" : "0");
    } catch {
      /* not kept */
    }
  };
  // Short by default: the tiles and the three horizons; the rest under the arrow.
  const [open, setOpenState] = useState(readOpen);
  useTakenIn(OPEN, () => setOpenState(readOpen()));
  const setOpen = (v: boolean) => {
    setOpenState(v);
    try {
      localStorage.setItem(OPEN_KEY(), v ? "1" : "0");
    } catch {
      /* not kept */
    }
  };
  const [place, setPlace] = useState<Place>(readPlace);
  const box = useRef<HTMLDivElement>(null);
  // A drag moved it: the click that ends the drag must not also switch the timeframe.
  const dragged = useRef(false);
  const grab = (e: ReactPointerEvent, how: "move" | "size") => {
    if (e.button !== 0) return;
    const el = box.current;
    const frame = el?.offsetParent as HTMLElement | null;
    if (!el || !frame) return;
    const from = { x: e.clientX, y: e.clientY, ...place, w: el.offsetWidth, h: el.offsetHeight };
    dragged.current = false;
    let next = place;
    const target = e.currentTarget as Element;
    const pointer = e.pointerId;
    const move = (m: PointerEvent) => {
      const dx = m.clientX - from.x;
      const dy = m.clientY - from.y;
      if (!dragged.current && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!dragged.current) {
        // Once it is a drag, not a click on a cell: the chart below stops following the pointer.
        try {
          target.setPointerCapture(pointer);
        } catch {
          /* the window's listeners carry it */
        }
      }
      dragged.current = true;
      // The table is scaled from its top right corner, so its own width and height (from.w, from.h) stay as at zoom 1.
      if (how === "size") {
        // Pulled out from the bottom left corner: wider is bigger.
        next = fitPlace({ ...from, zoom: (from.w * from.zoom - dx) / from.w }, from.w, from.h, frame.clientWidth, frame.clientHeight);
      } else {
        next = fitPlace({ ...from, right: from.right - dx, top: from.top + dy }, from.w, from.h, frame.clientWidth, frame.clientHeight);
      }
      // Moved on the element itself while dragging, once a frame: a render per pixel is what made it lag.
      if (!frameAsk) frameAsk = requestAnimationFrame(paint);
    };
    let frameAsk = 0;
    const paint = () => {
      frameAsk = 0;
      el.style.right = `${next.right}px`;
      el.style.top = `${next.top}px`;
      el.style.transform = `scale(${next.zoom})`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (frameAsk) cancelAnimationFrame(frameAsk);
      if (!dragged.current) return;
      setPlace({ right: next.right, top: next.top, zoom: next.zoom });
      try {
        localStorage.setItem(PLACE_KEY(), JSON.stringify({ right: next.right, top: next.top, zoom: next.zoom }));
      } catch {
        /* not kept */
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // Read once a minute, the slow ones less: the scores move with closed bars, and the chart's own timeframe
  // keeps its faster feed, which these share.
  // Back to the corner at the normal size: a double click on the table.
  const home = () => {
    resetReadPlace();
    setPlace(HOME);
  };
  // Kept inside the chart whatever was saved, and when the chart or the table changes size.
  useEffect(() => {
    const el = box.current;
    const frame = el?.offsetParent as HTMLElement | null;
    if (!el || !frame || typeof ResizeObserver === "undefined") return;
    const fit = () =>
      setPlace((was) => {
        const p = fitPlace(was, el.offsetWidth, el.offsetHeight, frame.clientWidth, frame.clientHeight);
        return p.right === was.right && p.top === was.top && p.zoom === was.zoom ? was : p;
      });
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    ro.observe(el);
    return () => ro.disconnect();
  }, [symbol]);
  const m5 = useTerminalCandles(symbol, "5m", feed, 60_000).data?.candles;
  const m15 = useTerminalCandles(symbol, "15m", feed, 60_000).data?.candles;
  const h1 = useTerminalCandles(symbol, "1h", feed, 60_000).data?.candles;
  const h4 = useTerminalCandles(symbol, "4h", feed, 120_000).data?.candles;
  const d1 = useTerminalCandles(symbol, "1d", feed, 120_000).data?.candles;
  const r5 = useMemo(() => (m5 ? readTimeframe(m5) : null), [m5]);
  const r15 = useMemo(() => (m15 ? readTimeframe(m15) : null), [m15]);
  const r1 = useMemo(() => (h1 ? readTimeframe(h1) : null), [h1]);
  const r4 = useMemo(() => (h4 ? readTimeframe(h4) : null), [h4]);
  const rD = useMemo(() => (d1 ? readTimeframe(d1) : null), [d1]);
  const rW = useMemo(() => (d1 ? readTimeframe(weeklyBars(d1)) : null), [d1]);
  // How much of a normal day's range today has used.
  const used = useMemo(() => {
    const a = d1?.length ? dailyAtrLevels(d1) : null;
    const today = d1?.[d1.length - 1];
    return a && today ? ((today.h - today.l) / a.atr) * 100 : null;
  }, [d1]);
  // The weekly 200 needs about four years of days: two older pages, asked for once an hour.
  const firstDay = d1?.[0]?.t;
  const older = useQuery<Candle[]>({
    queryKey: ["market-read-older-days", symbol, feed, firstDay],
    enabled: !!symbol && firstDay != null && feed !== "sheet" && !off("weekly"),
    staleTime: 3_600_000,
    queryFn: async ({ signal }) => {
      const a = (await fetchTerminalPage(symbol!, "1d", firstDay!, feed, signal)).candles;
      const b = a.length ? (await fetchTerminalPage(symbol!, "1d", a[0].t, feed, signal)).candles : [];
      return [...b, ...a].filter((k) => k.t < firstDay!);
    },
  }).data;
  const ma = useMemo(() => (d1?.length && h4 ? maContext(h4, [...(older ?? []), ...d1]) : null), [d1, h4, older]);
  const chartBars = interval === "5m" ? m5 : interval === "15m" ? m15 : interval === "1h" ? h1 : interval === "4h" ? h4 : null;
  const volD = useMemo(() => (d1 ? volState(d1) : null), [d1]);
  const volC = useMemo(() => (chartBars ? volState(chartBars) : null), [chartBars]);
  const rv = useMemo(() => (d1 ? realizedVol(d1, crypto) : null), [d1, crypto]);
  const reads = [r5, r15, r1, r4, rD, rW];
  const named: Record<string, TfRead | null> = { "5m": r5, "15m": r15, "1h": r1, "4h": r4, "1d": rD, "1D": rD, "1W": rW };
  const hName = higherOf(interval);
  const hz = horizons(r15, r1, r4, rD);
  const say = advice(named[interval] ?? null, named[hName] ?? null, hName);

  // What the chart draws for the row under the mouse; with nothing under it, for the pinned tile.
  const weeks = useMemo(() => (d1 ? weeklyBars(d1) : null), [d1]);
  const focus = useLayout().version === "v5";
  const structureHint = useMemo(() => {
    if (!focus) return "";
    const index = TILES.findIndex(([tf]) => tf === hover);
    const frames = [m5,m15,h1,h4,d1,weeks];
    const bars = frames[index];
    return bars ? structureRead(bars,frames[index-1]) : "";
  }, [focus,hover,m5,m15,h1,h4,d1,weeks]);
  const overlay = useMemo<ReadOverlay>(() => {
    const atr = d1?.length ? dailyAtrLevels(d1) : null;
    const px = d1?.[d1.length - 1]?.c ?? null;
    // How far a level is from price, in daily ATRs: on the MAs row's lines, and to fade the HTF ones.
    const away = (p: number | null) => (p != null && px != null && atr?.atr ? (p - px) / atr.atr : null);
    const withAtr = (l: ContextLevel[]) => l.map((x) => {
      const d = away(x.price);
      return d == null ? x : { ...x, title: `${x.title} ${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} ATR` };
    });
    const barsOf = (tf: string) => (tf === "5m" ? m5 : tf === "15m" ? m15 : tf === "1h" ? h1 : tf === "4h" ? h4 : tf === "1D" ? d1 : weeks);
    const ownTf = (tf: string) => TILES.some(([n, iv]) => n === tf && iv === interval);
    const forWhat = (what: string): ReadOverlay => {
      // The averages as they moved, not where they are today only.
      if (what === "mas") return ma && h4 && d1 ? { band: null, lines: [], curves: maCurves(h4 as any, [...(older ?? []), ...d1] as any) } : NO_OVERLAY;
      if (what === "weekly")
        return ma
          ? { band: null, lines: withAtr([...line(ma.at.weekOpen, "wO", "#868993", true), ...line(ma.at.monthOpen, "mO", "#868993", true)]), curves: weeklyCurves(weeklyBars([...(older ?? []), ...(d1 ?? [])] as any) as any, crypto) }
          : NO_OVERLAY;
      if (what === "atr") return atr ? { band: null, lines: [...line(atr.hi, "ATR hi", atr.reachedHi ? "#B39DDB" : "#7F8FA6", true), ...line(atr.lo, "ATR lo", atr.reachedLo ? "#B39DDB" : "#7F8FA6", true)] } : NO_OVERLAY;
      // Scalp, Intraday and Swing are two timeframes each: the higher one's band (it carries 60%), and both ones' swings and structure MAs.
      const pair = what === "Scalp" ? ["15m", "1h"] : what === "Intraday" ? ["1h", "4h"] : what === "Swing" ? ["4h", "1D"] : null;
      if (pair) {
        const hi = forWhat(pair[1]);
        const lo = forWhat(pair[0]);
        return { band: hi.band, lines: [...lo.lines, ...hi.lines], curves: [...(lo.curves ?? []), ...(hi.curves ?? [])] };
      }
      const tf = what;
      if (!(tf in TF_MS)) return NO_OVERLAY;
      const bars = barsOf(tf);
      const read = named[tf];
      // The chart's own timeframe already has its band drawn: only the lines, unnamed.
      const own = ownTf(tf);
      return { band: bars?.length && !own ? { ms: TF_MS[tf], points: trendBand(bars), label: tf } : null, lines: read ? trackLines(tf, read, bars, own) : [], curves: trackCurves(tf, bars, own) };
    };
    const lines: ContextLevel[] = [];
    const curves: NonNullable<ReadOverlay["curves"]> = [];
    let band: ReadOverlay["band"] = null;
    // Every timeframe above the chart's: its MAs, the far ones faint.
    if (htf) {
      const chartMs = tfMs(interval) ?? 0;
      for (const [tf] of TILES) {
        if (TF_MS[tf] <= chartMs) continue;
        for (const c of trackCurves(tf, barsOf(tf))) {
          const d = Math.abs(away(c.points[c.points.length - 1].v) ?? 0);
          curves.push({ ...c, fade: Math.max(0.2, 1 - d / 4) });
        }
      }
    }
    // The pinned timeframes, then whatever is under the mouse; the band is the one under the mouse, else the last pinned.
    for (const what of [...pinned, ...(hover && !pinned.includes(hover) ? [hover] : [])]) {
      const o = forWhat(what);
      lines.push(...o.lines);
      curves.push(...(o.curves ?? []));
      if (o.band && (what === hover || !band)) band = o.band;
    }
    // A pin, a horizon and HTF can all request the same curve. Later (inspected)
    // averages replace faded HTF copies. Keep different timeframes distinct.
    return lines.length || band || curves.length ? uniqueTracks({ lines, band, curves }) : NO_OVERLAY;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hover, pinned, htf, m5, m15, h1, h4, d1, weeks, ma, crypto, interval, older]);
  useEffect(() => onTrack(overlay), [overlay]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onTrack(NO_OVERLAY), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Desktop alerts: a 1h, 4h or 1D tile going into or out of a range, and the three horizons lining up or turning.
  // Only changes seen while this symbol is open are told; the first reading of a symbol tells nothing.
  const seen = useRef<{ symbol: string | null; regs: Record<string, number>; turn: string | null }>({ symbol: null, regs: {}, turn: null });
  useEffect(() => {
    const now = { "1h": r1?.reg, "4h": r4?.reg, "1D": rD?.reg };
    const was = seen.current;
    const fresh = was.symbol !== symbol;
    const tell = (title: string, body: string) => {
      if (!alerts || fresh || !notificationsAllowed()) return;
      new Notification(title, { body, tag: title });
    };
    const regs: Record<string, number> = fresh ? {} : { ...was.regs };
    for (const [tf, reg] of Object.entries(now)) {
      if (reg == null) continue;
      const before = regs[tf];
      if (before != null && before !== reg && (before === -1 || reg === -1)) tell(`${symbol} ${tf}: ${reg === -1 ? "now a range" : reg === 1 ? "range to trend" : "out of its range"}`, `Market Read, ${tf} score ${signed(named[tf]?.score ?? 0)}`);
      regs[tf] = reg;
    }
    const turn = hz?.turn ?? null;
    if (turn && !fresh && was.turn && turn !== was.turn && turn !== "mixed") tell(`${symbol}: ${turn}`, `Scalp ${signed(hz!.scalp)} · Intraday ${signed(hz!.intraday)} · Swing ${signed(hz!.swing)}`);
    seen.current = { symbol, regs, turn: turn ?? (fresh ? null : was.turn) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, alerts, r1?.reg, r4?.reg, rD?.reg, hz?.turn]);
  if (!symbol) return null;
  // The tiles keep to one line; the context rows under them wrap inside the table's fixed width.
  const cell = "px-0.5 text-center whitespace-nowrap";
  const row = "px-1.5 text-center";
  return (
    <div
      ref={box}
      className={`pointer-events-auto absolute z-10 cursor-grab touch-none select-none ${focus ? "" : "overflow-hidden "}w-[336px] rounded border border-[#363A45] font-mono text-[10px] leading-[16px] text-[#F2F3F5] shadow-sm active:cursor-grabbing`}
      style={{ visibility: concealed ? "hidden" : undefined, background: mix(PANEL, 1), right: place.right, top: place.top, transform: `scale(${place.zoom})`, transformOrigin: "top right" }}
      onPointerDown={(e) => grab(e, "move")}
      onDoubleClick={home}
      onMouseLeave={() => setHover(null)}
      data-testid="market-read"
    >
      {structureHint && <div className="pointer-events-none absolute inset-x-0 top-full z-10 mt-1 rounded border bg-card px-1 py-0.5 text-center text-foreground" data-testid="market-structure">{hover} · {structureHint}</div>}
      {open && say && !off("advice") && (
        <div className={`${row} border-b border-[#0E1118] text-[#C5C8D0]`} data-testid="market-read-advice">
          {say}
        </div>
      )}
      <div className="grid grid-cols-6 gap-px bg-[#0E1118]">
        {TILES.map(([tf, iv], i) => {
          const read = reads[i];
          // In a range the direction score has not worked: the tile goes dark so it cannot pull one way.
          const ranging = read?.reg === -1;
          const on = iv != null && interval === iv;
          return (
            <div
              key={tf}
              role={iv ? "button" : undefined}
              tabIndex={iv ? 0 : undefined}
              aria-pressed={iv ? on : undefined}
              onClick={() => iv && !dragged.current && onInterval(iv)}
              onKeyDown={(e) => {
                if (!iv || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                e.stopPropagation();
                onInterval(iv);
              }}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHover(tf)}
              onBlur={() => setHover(null)}
              onMouseEnter={() => setHover(tf)}
              title={read ? `${tf} · ${kind(read)} ${signed(read.score)} · ADX ${Math.round(read.adx)} · RSI ${Math.round(read.rsi)} · band ${read.width.toFixed(1)} ATR${ranging ? ` · ${Math.round(read.rpos * 100)}% of the 50-bar range` : ""}` : "Not enough candles yet"}
              className={`${iv ? "cursor-pointer" : ""} transition-[filter] motion-reduce:transition-none outline-offset-[-1px] hover:brightness-125 focus-visible:brightness-125 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white ${on ? "outline outline-1 outline-[#F2F3F5]/70" : ""}`}
              data-testid={`market-read-${tf}`}
            >
              <div className={`${cell} pt-0.5 font-semibold`} style={{ background: !read || ranging ? mix(NEUTRAL, 0.9) : fill(read.score) }}>
                <div>{tf}</div>
                <div className="text-[11px]">{read ? tileText(read, hover === tf) : "·"}</div>
                {!off("spark") ? <Spark values={read?.history ?? []} /> : <div className="h-0.5" />}
              </div>
              {!off("kinds") && (
                <div
                  className={`${cell} mt-px cursor-pointer text-[#C5C8D0]`}
                  style={{ background: read && !ranging ? under(read.score) : mix(PANEL, 1) }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!dragged.current) pin(tf);
                  }}
                  title={pinned.includes(tf) ? "Pinned: this timeframe's band and lines stay on the chart. Click to let go." : "Click to keep this timeframe's band and lines on the chart"}
                  data-testid={`market-read-pin-${tf}`}
                >
                  {pinned.includes(tf) ? <Pin className="mr-0.5 inline h-2.5 w-2.5 -translate-y-px" aria-label="pinned" /> : ""}
                  {read ? `${kind(read)}${read.marks ? ` ${read.marks}` : ""}` : " "}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {hz && !off("horizons") && (
        <div title={`Each is two timeframes, the higher one 60%.`} data-testid="market-read-horizons">
          <div className="mt-px grid grid-cols-3 gap-px bg-[#0E1118] font-semibold">
            {(
              [
                ["Scalp", hz.scalp],
                ["Intraday", hz.intraday],
                ["Swing", hz.swing],
              ] as const
            ).map(([name, s], i) => (
              <div
                key={name}
                role="button"
                tabIndex={0}
                className={`${cell} cursor-pointer hover:brightness-125`}
                style={{ background: fill(s) }}
                title={`${signed(s)} · ${["15m + 1h", "1h + 4h", "4h + 1D"][i]} · click for the ${HORIZON_IV[i]} chart`}
                onMouseEnter={() => setHover(name)}
                onClick={() => !dragged.current && onInterval(HORIZON_IV[i])}
                data-testid={`market-read-horizon-${name.toLowerCase()}`}
              >
                {name} {side(s)}
              </div>
            ))}
          </div>
          {open && <div
            className={`${cell} mt-px font-semibold`}
            title="Scalp, Intraday and Swing together: all up or down, turning (the short ones against the long one), a dip in an uptrend, a bounce against the trend, or mixed"
            data-testid="market-read-turn"
            style={{
              background:
                hz.turn === "turning up" || hz.turn === "all up"
                  ? mix(rgb(UP), 0.4)
                  : hz.turn === "turning down" || hz.turn === "all down"
                    ? mix(rgb(DOWN), 0.4)
                    : hz.turn === "dip in an uptrend"
                      ? mix(rgb(UP), 0.16)
                      : hz.turn === "bounce against the trend"
                        ? mix(rgb(DOWN), 0.16)
                        : undefined,
            }}
          >
            {hz.turn}
          </div>}
        </div>
      )}
      {open && ma && !off("mas") && (
        <div
          className={`${row} border-t border-[#0E1118] text-[#C5C8D0]`}
          style={{ background: ma.nKnown === 5 && ma.nUp === 5 ? mix(rgb(UP), 0.22) : ma.nKnown === 5 && ma.nDown === 5 ? mix(rgb(DOWN), 0.22) : undefined }}
          title="Price against the 4h EMA 200, the daily 21 EMA, 50 SMA and 200 SMA, and the weekly band. Context, not in the score."
          onMouseEnter={() => setHover("mas")}
          data-testid="market-read-mas"
        >
          MAs {ma.nUp}/{ma.nKnown} · 4h200 {mark(ma.h4200)} 21D {mark(ma.d21)} 50D {mark(ma.d50)} 200D {mark(ma.d200)}
          {ma.p200 != null ? ` ${pct(ma.p200)}` : ""}
        </div>
      )}
      {open && ma && !off("weekly") && (
        <div className={`${row} border-t border-[#0E1118] text-[#C5C8D0]`} title="Weekly 20 SMA / 21 EMA band, the weekly 200, the daily 50 / 200 cross and the days since, price over the daily 200 (M), and this week's and month's open." onMouseEnter={() => setHover("weekly")} data-testid="market-read-weekly">
          W band {ma.band == null ? "·" : ma.band === "up" ? "▲" : ma.band === "down" ? "▼" : "in"}
          {crypto && ma.p200w != null ? ` 200W ${pct(ma.p200w)}` : ""} {ma.cross ? `${ma.cross.golden ? "golden" : "death"} ${ma.cross.days == null ? "(old)" : `${ma.cross.days}d`}` : "cross n/a"}
          {crypto && ma.mayer != null ? ` M ${ma.mayer.toFixed(2)}` : ""}
          {ma.weekOpen != null ? ` wO ${mark(ma.weekOpen)}` : ""}
          {ma.monthOpen != null ? ` mO ${mark(ma.monthOpen)}` : ""}
        </div>
      )}
      {open && used != null && !off("atr") && (
        <div className={`${row} border-t border-[#0E1118] ${used >= 100 ? "text-[#E8EAED]" : "text-[#8A8F9C]"}`} title="How much of a normal day's range today has used" onMouseEnter={() => setHover("atr")} data-testid="market-read-atr">
          ATR {"▰".repeat(Math.round(Math.min(used, 100) / 10))}
          {"▱".repeat(10 - Math.round(Math.min(used, 100) / 10))} {Math.round(used)}%
        </div>
      )}
      {open && volD && !off("vol") && (
        <div
          className={`${row} border-t border-[#0E1118] ${volD.word === "wild" || volC?.word === "wild" ? "text-[#E8EAED]" : volD.word === "quiet" && (!volC || volC.word === "quiet") ? "text-[#8A8F9C]" : "text-[#C5C8D0]"}`}
          title="How big the candles are against this market's own last 200, on the day and on this chart; RV is the last 30 days' realized volatility in yearly terms. Nothing about direction."
          data-testid="market-read-vol"
        >
          Vol 1D {volD.word}
          {volD.turn ? ` ${volD.turn}` : ""}
          {volC && interval !== "1d" ? ` · chart ${volC.word}${volC.turn ? ` ${volC.turn}` : ""}` : ""}
          {rv != null ? ` · RV ${Math.round(rv)}%` : ""}
          {volD.squeeze || volC?.squeeze ? ` · squeeze${volD.squeeze && interval !== "1d" ? " 1D" : ""}` : ""}
        </div>
      )}
      <div className="relative flex border-t border-[#0E1118]">
      <button
        type="button"
        className={`absolute right-1 top-0 px-1 text-[9px] ${htf ? "text-[#F2F3F5]" : "text-[#8A8F9C] hover:text-[#F2F3F5]"}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setHtf(!htf)}
        aria-pressed={htf}
        title="Every higher timeframe's MAs on the chart, the far ones faint"
        data-testid="market-read-htf"
      >
        HTF
      </button>
      <button
        type="button"
        className="flex w-full justify-center text-[#8A8F9C] hover:text-[#F2F3F5]"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setOpen(!open)}
        title={open ? "Less" : "More: what to do, MAs, weekly, ATR, volatility"}
        data-testid="market-read-more"
      >
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>
      </div>
      <div className="absolute bottom-0 left-0 h-3 w-3 cursor-nesw-resize" onPointerDown={(e) => (e.stopPropagation(), grab(e, "size"))} title="Drag to resize · double click the table to reset" data-testid="market-read-resize">
        <span className="absolute bottom-[2px] left-[2px] h-1.5 w-1.5 border-b border-l border-[#8A8F9C]" />
      </div>
    </div>
  );
});

/** One market in the scan: its four readings and the three horizons, read every five minutes. */
/** One timeframe's reading in a line, for the strip under the scan. */
export function readLine(name: string, tf: string, r: TfRead | null): string {
  if (!r) return `${name} ${tf} · not enough candles yet`;
  const st = r.st === 1 ? "structure up" : r.st === -1 ? "structure down" : "no break";
  const dv = r.dv === 1 ? " · bull div" : r.dv === -1 ? " · bear div" : "";
  return `${name} ${tf} · ${kind(r)} ${signed(r.score)} (${r.dScore >= 0 ? "+" : "−"}${Math.abs(Math.round(r.dScore))} in 10) · ADX ${Math.round(r.adx)} · RSI ${Math.round(r.rsi)} · ${st} · ${Math.round(r.rpos * 100)}% of range${dv}${r.marks ? ` · ${r.marks}` : ""}`;
}

const SCAN_TF = ["15m", "1h", "4h", "1d"] as const;
/** Scalp, intraday and swing open the chart they lean on most. */
const HORIZON_TF = ["15m", "1h", "4h"] as const;

function ScanRow({ name, symbol, feed, on, onOpen, onDetail, onScores, index }: { name: string; symbol: string; feed: Feed; on: boolean; onOpen: (tf?: ReadInterval) => void; onDetail: (s: string | null) => void; onScores: (name: string, s: (number | null)[]) => void; index: number }) {
  const every = 300_000;
  // One row after another, not all at once: fourteen markets on four timeframes would be 56 reads in one go.
  const [go, setGo] = useState(index === 0);
  useEffect(() => {
    if (go) return;
    const t = setTimeout(() => setGo(true), index * 350);
    return () => clearTimeout(t);
  }, [go, index]);
  const sym = go ? symbol : null;
  const m15 = useTerminalCandles(sym, "15m", feed, every).data?.candles;
  const h1 = useTerminalCandles(sym, "1h", feed, every).data?.candles;
  const h4 = useTerminalCandles(sym, "4h", feed, every).data?.candles;
  const d1 = useTerminalCandles(sym, "1d", feed, every).data?.candles;
  const reads = useMemo(() => [m15, h1, h4, d1].map((b) => (b ? readTimeframe(b) : null)), [m15, h1, h4, d1]);
  const hz = horizons(reads[0], reads[1], reads[2], reads[3]);
  // The figures the scan sorts by: the four timeframes, then scalp, intraday, swing; a range counts as none.
  const scores = [...reads.map((r) => (r && r.reg !== -1 ? r.score : null)), hz?.scalp ?? null, hz?.intraday ?? null, hz?.swing ?? null];
  const scoreSig = scores.join(",");
  useEffect(() => {
    onScores(name, scores);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, scoreSig]);
  const open = (tf?: ReadInterval) => (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onOpen(tf);
  };
  return (
    <tr onClick={open()} onMouseLeave={() => onDetail(null)} className={`cursor-pointer ${on ? "outline outline-1 outline-offset-[-1px] outline-[#F2F3F5]/60" : ""}`} data-testid={`market-scan-${name}`}>
      <td className="px-2 text-left font-semibold hover:brightness-125" onMouseEnter={() => onDetail(reads.map((r, i) => readLine(name, SCAN_TF[i], r)).join("\n"))}>
        {name}
      </td>
      {reads.map((r, i) => {
        const ranging = r?.reg === -1;
        return (
          <td
            key={i}
            onClick={open(SCAN_TF[i])}
            onMouseEnter={() => onDetail(readLine(name, SCAN_TF[i], r))}
            className="px-2 text-center hover:brightness-150"
            style={{ background: !r || ranging ? mix(NEUTRAL, 0.9) : fill(r.score) }}
            data-testid={`market-scan-${name}-${SCAN_TF[i]}`}
          >
            {r ? tileText(r) : "·"}
          </td>
        );
      })}
      {[hz?.scalp, hz?.intraday, hz?.swing].map((s, i) => (
        <td
          key={`h${i}`}
          onClick={open(HORIZON_TF[i])}
          onMouseEnter={() => onDetail(s == null ? null : `${name} ${["scalp", "intraday", "swing"][i]} ${signed(s)} · ${["15m and 1h", "1h and 4h", "4h and 1D"][i]}${hz && hz.turn !== "mixed" ? ` · ${hz.turn}` : ""}`)}
          className="px-2 text-center hover:brightness-150"
          style={{ background: s == null ? undefined : fill(s) }}
        >
          {s == null ? "·" : side(s)}
        </td>
      ))}
      <td className="px-2 text-left text-[#C5C8D0]">{hz && hz.turn !== "mixed" ? hz.turn : ""}</td>
    </tr>
  );
}

/** Market Read across the Call Sheet's markets, one line each: where the timeframes agree. A click opens that chart, on the timeframe clicked; the reading under the mouse is spelled out below. */
export function MarketScan({
  markets,
  current,
  onOpen,
  added = [],
  onAdd,
}: {
  markets: { name: string; symbol: string; feed: Feed }[];
  current: string | null;
  onOpen: (name: string, tf?: ReadInterval) => void;
  /** The markets added by hand, and adding one (again: taking it out). */
  added?: string[];
  onAdd?: (name: string) => void;
}) {
  const [detail, setDetail] = useState<string | null>(null);
  // Sorted by a column: strongest up first (for longs), then strongest down first (for shorts), then as listed.
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [scores, setScores] = useState<Record<string, (number | null)[]>>({});
  const onScores = useCallback((name: string, s: (number | null)[]) => setScores((was) => ({ ...was, [name]: s })), []);
  const [typed, setTyped] = useState("");
  const rows = useMemo(() => {
    const listed = markets.map((m, i) => ({ m, i }));
    if (!sort) return listed;
    const v = (name: string) => scores[name]?.[sort.col] ?? null;
    return listed.sort((a, b) => {
      const x = v(a.m.name);
      const y = v(b.m.name);
      if (x == null || y == null) return x == null ? (y == null ? a.i - b.i : 1) : -1;
      return (y - x) * sort.dir || a.i - b.i;
    });
  }, [markets, sort, scores]);
  const head = (col: number) => () => setSort((s) => (s?.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null));
  return (
    <div style={{ background: "#0E1118" }}>
      <table className="border-separate border-spacing-px font-mono text-[11px] leading-[20px] text-[#F2F3F5]" data-testid="market-scan">
        <thead>
          <tr className="text-[#8A8F9C]" style={{ background: mix(PANEL, 1) }}>
            {["", "15m", "1h", "4h", "1D", "Scalp", "Intra", "Swing", ""].map((h, i) => {
              const col = i - 1;
              const sortable = col >= 0 && col < 7;
              const on = sort?.col === col;
              return (
                <th
                  key={i}
                  onClick={sortable ? head(col) : undefined}
                  title={sortable ? (on ? (sort!.dir === 1 ? "Strongest up first · click for down" : "Strongest down first · click to clear") : `Sort by ${h}: up first`) : undefined}
                  className={`px-2 font-normal ${sortable ? "cursor-pointer select-none hover:text-[#F2F3F5]" : ""} ${on ? "text-[#F2F3F5]" : ""}`}
                  data-testid={sortable ? `market-scan-sort-${h}` : undefined}
                >
                  {h}
                  {on ? (sort!.dir === 1 ? " ▲" : " ▼") : ""}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody style={{ background: mix(PANEL, 1) }}>
          {rows.map(({ m, i }) => (
            <ScanRow key={m.name} {...m} index={i} on={m.symbol === current} onOpen={(tf) => onOpen(m.name, tf)} onDetail={setDetail} onScores={onScores} />
          ))}
        </tbody>
      </table>
      <div className="min-h-[60px] whitespace-pre-line px-2 py-1 font-mono text-[11px] leading-[16px] text-[#C5C8D0]" data-testid="market-scan-detail">
        {detail ?? <span className="text-[#8A8F9C]">Hover a cell for its reading · click to open that timeframe · click a heading to sort</span>}
      </div>
      {onAdd && (
        <form
          className="px-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            const k = typed.trim().toUpperCase();
            if (k) onAdd(k);
            setTyped("");
          }}
        >
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={added.length ? `Add a coin · added: ${added.join(" ")}` : "Add a coin"}
            title="Enter adds it to the scan; a coin already added comes out"
            className="w-full rounded border border-[#363A45] bg-transparent px-1.5 py-0.5 font-mono text-[11px] text-[#F2F3F5] outline-none placeholder:text-[#8A8F9C] focus:border-[#8A8F9C]"
            data-testid="market-scan-add"
          />
        </form>
      )}
    </div>
  );
}
