/** The app's colours: which theme is on, the money colours and the bullish and bearish pair. Apart from the shell, so a chart can read them without loading it. */
import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { hexToHsl } from "@/lib/chart-theme";

/**
 * Themes are token sets in index.css, selected by a data-theme attribute; this
 * provider only decides which one is on. The choice persists — a trader who
 * picked Terminal yesterday should not be handed Chart every morning.
 */
export const THEMES = [
  { id: "chart", name: "Chart", dark: true, swatch: "hsl(224 100% 58%)" },
  { id: "lagoon", name: "Lagoon", dark: true, swatch: "#48d6ca" },
  { id: "iris", name: "Iris", dark: true, swatch: "#b3a0ff" },
  { id: "ember", name: "Ember", dark: true, swatch: "hsl(6 85% 57%)" },
  { id: "terminal", name: "Terminal", dark: true, swatch: "hsl(145 75% 44%)" },
  { id: "midnight", name: "Midnight", dark: true, swatch: "hsl(213 95% 60%)" },
  { id: "v4", name: "Graphite", dark: true, swatch: "#ff9859" },
  { id: "candle", name: "Candle", dark: true, swatch: "linear-gradient(90deg, #d9d7d0 50%, #2962ff 50%)" },
  { id: "paper", name: "Paper", dark: false, swatch: "hsl(220 12% 87%)" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

// v2: the chart palette became the default, so a stored "ember" from before
// it existed is not read as a choice.
const THEME_KEY = "edgeline.theme.v2";
// v2: green and red became the default again, so a gold/blue stored before is not read as a choice.
const PALETTE_KEY = "edgeline.palette.v2";

/** Money colours: gold up and blue down like the charts, or the classic green and red. */
export const PALETTES = [
  { id: "classic", name: "Green / red", up: "#10b981", down: "#ef4444" },
  { id: "chart", name: "Gold / blue", up: "#f5c542", down: "#2962ff" },
] as const;
export type PaletteId = (typeof PALETTES)[number]["id"];

/**
 * Bullish, bearish and two-sided. "match" follows the up and down colours, so a bullish call and a winning trade
 * read the same; the others are presets, and "custom" takes the reader's own two colours.
 */
export const BIAS_PRESETS = [
  { id: "match", name: "Match up / down", bull: null, bear: null },
  { id: "goldgrey", name: "Gold / grey", bull: "#f5c542", bear: "#9aa0ac" },
  { id: "tealpink", name: "Teal / pink", bull: "#26a69a", bear: "#ec407a" },
] as const;
export interface BiasChoice {
  id: "match" | "goldgrey" | "tealpink" | "custom";
  bull?: string;
  bear?: string;
}
const BIAS_KEY = "edgeline.bias";
function storedBias(shelf: string): BiasChoice {
  try {
    const v = JSON.parse(localStorage.getItem(BIAS_KEY + shelf) ?? "null");
    if (v && ["match", "goldgrey", "tealpink", "custom"].includes(v.id)) return v as BiasChoice;
  } catch {
    /* default */
  }
  return { id: "match" };
}
const biasHex = (c: BiasChoice): { bull: string; bear: string } | null => {
  if (c.id === "custom") return c.bull && c.bear ? { bull: c.bull, bear: c.bear } : null;
  const p = BIAS_PRESETS.find((x) => x.id === c.id);
  return p && p.bull && p.bear ? { bull: p.bull, bear: p.bear } : null;
};

function storedPalette(shelf: string): PaletteId {
  try {
    return localStorage.getItem(PALETTE_KEY + shelf) === "chart" ? "chart" : "classic";
  } catch {
    return "classic";
  }
}

/*
 * Guarded: this provider sits outside everything, so a browser that blocks
 * storage (a private window, strict site settings) threw here and took the
 * whole app down for the sake of a colour preference.
 */
function storedTheme(shelf: string): ThemeId {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(THEME_KEY + shelf);
  } catch {
    raw = null;
  }
  return THEMES.some((t) => t.id === raw) ? (raw as ThemeId) : shelf ? "chart" : "v4";
}

const ThemeCtx = createContext<{
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  palette: PaletteId;
  setPalette: (p: PaletteId) => void;
  bias: BiasChoice;
  setBias: (b: BiasChoice) => void;
}>({
  theme: "chart",
  setTheme: () => {},
  palette: "classic",
  setPalette: () => {},
  bias: { id: "match" },
  setBias: () => {},
});

export const useTheme = () => useContext(ThemeCtx);

/** `shelf`: kept apart under this ending, for the shared chart page: what is picked there does not change the app. */
export function ThemeProvider({ children, shelf = "" }: { children: React.ReactNode; shelf?: string }) {
  const [theme, setTheme] = useState<ThemeId>(() => storedTheme(shelf));
  const [palette, setPalette] = useState<PaletteId>(() => storedPalette(shelf));
  const [bias, setBias] = useState<BiasChoice>(() => storedBias(shelf));

  // Before the other effects of the same change: a chart redrawn for the new theme reads its colours from the page.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const def = THEMES.find((t) => t.id === theme)!;
    // One beat of cross-fade around the swap, then remove it — a permanent
    // global transition would make every hover feel gluey.
    root.classList.add("theme-anim");
    root.classList.toggle("dark", def.dark);
    root.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY + shelf, theme);
    } catch {
      /* not remembered; still applied */
    }
    const t = setTimeout(() => root.classList.remove("theme-anim"), 300);
    return () => clearTimeout(t);
  }, [theme]);

  // Before the other effects too: a chart's levels are coloured again from it.
  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    try {
      localStorage.setItem(PALETTE_KEY + shelf, palette);
    } catch {
      /* not remembered; still applied */
    }
  }, [palette]);

  // Bullish and bearish: set on the page as the two tokens everything reads; none set follows up and down.
  useEffect(() => {
    const root = document.documentElement;
    const hex = biasHex(bias);
    const bull = hex && hexToHsl(hex.bull);
    const bear = hex && hexToHsl(hex.bear);
    if (bull && bear) {
      root.style.setProperty("--bull", bull);
      root.style.setProperty("--bear", bear);
    } else {
      root.style.removeProperty("--bull");
      root.style.removeProperty("--bear");
    }
    try {
      localStorage.setItem(BIAS_KEY + shelf, JSON.stringify(bias));
    } catch {
      /* not remembered; still applied */
    }
  }, [bias]);

  return (
    <ThemeCtx.Provider value={{ theme, setTheme, palette, setPalette, bias, setBias }}>{children}</ThemeCtx.Provider>
  );
}
