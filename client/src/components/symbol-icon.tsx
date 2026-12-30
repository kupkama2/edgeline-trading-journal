import { SYMBOL_MARKS } from "@/lib/symbol-marks";

/**
 * A market's own mark: a small coloured disc with its glyph (or first letter), so a row is read by shape and colour
 * before the ticker is. Shown only in the looks that ask for it (the V4 theme): elsewhere it takes no room.
 */
const KNOWN: Record<string, [string, string]> = {
  BTC: ["₿", "#f7931a"],
  ETH: ["♦", "#627eea"],
  SOL: ["≋", "#9945ff"],
  HYPE: ["H", "#50d2c1"],
  ZEC: ["ⓩ", "#f4b728"],
  XRP: ["✕", "#7a8494"],
  DOGE: ["Ð", "#c2a633"],
  BNB: ["◆", "#f3ba2f"],
  LINK: ["⬡", "#2a5ada"],
  AVAX: ["▲", "#e84142"],
  SUI: ["◍", "#4da2ff"],
  NQ: ["N", "#8eb6ff"],
  ES: ["S", "#76bfd9"],
  GOLD: ["Au", "#e0b34c"],
  NVDA: ["N", "#76b900"],
};
KNOWN.XAU = KNOWN.GOLD;
KNOWN.XAG = KNOWN.SILVER = ["Ag", "#a9b4c2"];
const HUES = ["#ff9859", "#8eb6ff", "#b19af6", "#6ed3c3", "#76bfd9", "#ffc178", "#ff858d", "#72d9ba"];

/** The ticker without its venue prefix or quote: xyz:GOLD → GOLD, BTCUSDT → BTC. */
export const bareSymbol = (s: string): string =>
  (s.includes(":") ? s.slice(s.indexOf(":") + 1) : s)
    .toUpperCase()
    .replace(/[-/_ ]?(USDT|USDC|USD|PERP)$/, "") || s.toUpperCase();

/** A market as a list prints it: without the venue prefix, which says nothing there. The real name stays on the row. */
export const shownMarket = (s: string): string => s.slice(s.indexOf(":") + 1);

export function symbolMark(symbol: string): { glyph: string; color: string } {
  const b = bareSymbol(symbol);
  const k = KNOWN[b];
  if (k) return { glyph: k[0], color: k[1] };
  let h = 0;
  for (let i = 0; i < b.length; i++) h = (h * 31 + b.charCodeAt(i)) >>> 0;
  return { glyph: b.replace(/[^A-Z0-9]/g, "").slice(0, 1) || "?", color: HUES[h % HUES.length] };
}

export function SymbolIcon({ symbol, size = 16 }: { symbol: string; size?: number }) {
  const real = SYMBOL_MARKS[bareSymbol(symbol)];
  if (real) {
    const [kind, color, path] = real;
    return (
      <span className="sym-icon" aria-hidden style={{ width: size, height: size }}>
        {kind === 0 ? (
          <svg viewBox="0 0 24 24" width={size} height={size}>
            <circle cx="12" cy="12" r="12" fill={color} />
            <path d={path} fill="#fff" transform="translate(5.04 5.04) scale(0.58)" />
          </svg>
        ) : (
          <svg viewBox="0 0 32 32" width={size} height={size}>
            <circle cx="16" cy="16" r="15" fill="#fff" />
            <path d={path} fill={color} fillRule="evenodd" />
          </svg>
        )}
      </span>
    );
  }
  const m = symbolMark(symbol);
  return (
    <span className="sym-icon" aria-hidden style={{ width: size, height: size, fontSize: Math.round(size * 0.6), background: m.color }}>
      {m.glyph}
    </span>
  );
}
