/** Small wordings the server's watchers share: an error in a line, a price as people read it. */

/** An error's own words, cut to a length a log line or a message can carry. */
export const said = (err: unknown, max = 300): string => String((err as any)?.message ?? err).slice(0, max);

/** A price as people read it: grouped with two decimals from 100 up, six significant figures below. */
export const fmtPrice = (n: number): string => (Math.abs(n) >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(+n.toPrecision(6)));
