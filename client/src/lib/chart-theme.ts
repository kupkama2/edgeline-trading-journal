// Canvas cannot resolve a CSS custom property. Match the price columns in index.css.
export const PRICE_FONT = '"Edgeline Figures", "IBM Plex Sans Variable", ui-sans-serif, system-ui, sans-serif';

/**
 * The owner's chart colours, as on his TradingView: light grey candles up,
 * blue candles down, coach levels in orange.
 */
export const CANDLE_UP = "#b2b5be";
export const CANDLE_DOWN = "#2962ff";
export const LEVEL = "#ff9800";

/*
 * Money up and money down for code that needs a hex (canvas charts, SVG
 * strokes). Follows the palette switch in the theme menu: green and red by
 * default, gold and blue when "chart" is picked. Read at draw time.
 */
// Green and red unless the theme menu picked the chart palette.
const classic = () => typeof document === "undefined" || document.documentElement.dataset.palette !== "chart";
export const upColor = () => (classic() ? "#10b981" : "#f5c542");
export const downColor = () => (classic() ? "#ef4444" : "#2962ff");
/** A coach's direction as a colour for code that needs one (chart marks): whatever the theme menu set for bullish and bearish. */
export const biasColor = (which: "bull" | "bear" | "two"): string => {
  if (typeof document === "undefined") return which === "bull" ? upColor() : which === "bear" ? downColor() : "#a78bfa";
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${which}`).trim();
  return v ? `hsl(${v})` : which === "bull" ? upColor() : which === "bear" ? downColor() : "#a78bfa";
};
/** Same colours with an alpha, for fills. */
export const upRgba = (a: number) => (classic() ? `rgba(16, 185, 129, ${a})` : `rgba(245, 197, 66, ${a})`);
export const downRgba = (a: number) => (classic() ? `rgba(239, 68, 68, ${a})` : `rgba(41, 98, 255, ${a})`);

/** "#rrggbb" as the "h s% l%" the theme's colour tokens are written in. */
export function hexToHsl(hex: string): string | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return `${Math.round(((h * 60) + 360) % 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}
