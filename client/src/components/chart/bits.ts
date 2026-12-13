/** Small pieces the chart and its replay share. */

/** A toggle button's classes: lit when on. */
export const pill = (on: boolean) =>
  `rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-tight transition-colors ${
    on
      ? "border-primary/60 bg-secondary text-foreground"
      : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
  }`;

/** A journal candle: milliseconds and short names, as the server sends them. */
export type Candle = { t: number; o: number; h: number; l: number; c: number; v?: number };
