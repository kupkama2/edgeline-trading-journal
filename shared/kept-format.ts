/**
 * Dates and numbers written the way `toLocaleString` writes them, with the formatter kept.
 *
 * `date.toLocaleDateString("en-GB", {...})` and `n.toLocaleString("en-US", {...})` build a new formatter on
 * every call when they are given options, which costs far more than the formatting: the Coaches page alone
 * asked for some 900 of them to draw once, and again on every price tick. These write the same text from one
 * formatter per set of options.
 */

/*
 * A formatter keeps the time zone it was built in. This device's offset from UTC is looked at once a second at
 * most, and when it has moved (the zone was changed, or the clocks went forward or back) every kept date
 * formatter is built again on its next use. January's and July's offsets are looked at too: Phoenix and Denver
 * are the same all winter, and an hour apart on a date in summer.
 */
const offsets = (now: number): string => {
  const d = new Date(now);
  const y = d.getFullYear();
  return `${d.getTimezoneOffset()},${new Date(y, 0, 1).getTimezoneOffset()},${new Date(y, 6, 1).getTimezoneOffset()}`;
};
let zoneOffset = offsets(Date.now());
let zoneAsked = Date.now();
let zoneGen = 0;
function zone(now = Date.now()): number {
  if (now - zoneAsked >= 1000 || now < zoneAsked) {
    zoneAsked = now;
    const o = offsets(now);
    if (o !== zoneOffset) {
      zoneOffset = o;
      zoneGen++;
    }
  }
  return zoneGen;
}

/**
 * The same text as `date.toLocaleString(locale, options)`, or as `toLocaleDateString` and `toLocaleTimeString`
 * when the options name the fields to show (none are added here).
 */
export function keptDateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): (d: Date) => string {
  let made: Intl.DateTimeFormat | null = null;
  let gen = -1;
  return (d) => {
    // `format` throws on a date that is none; `toLocaleString` says so.
    if (Number.isNaN(d.getTime())) return "Invalid Date";
    // One with a zone of its own never needs building again.
    const g = options.timeZone ? 0 : zone();
    if (!made || g !== gen) {
      made = new Intl.DateTimeFormat(locale, options);
      gen = g;
    }
    return made.format(d);
  };
}

/** The same text as `n.toLocaleString(locale, optionsOf(digits))`: one formatter for each number of digits asked for. */
export function keptNumberFormat(locale: string, optionsOf: (digits: number) => Intl.NumberFormatOptions): (n: number, digits: number) => string {
  const made = new Map<number, Intl.NumberFormat>();
  return (n, digits) => {
    let f = made.get(digits);
    if (!f) made.set(digits, (f = new Intl.NumberFormat(locale, optionsOf(digits))));
    return f.format(n);
  };
}
