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
/** Same colours with an alpha, for fills. */
export const upRgba = (a: number) => (classic() ? `rgba(16, 185, 129, ${a})` : `rgba(245, 197, 66, ${a})`);
export const downRgba = (a: number) => (classic() ? `rgba(239, 68, 68, ${a})` : `rgba(41, 98, 255, ${a})`);
