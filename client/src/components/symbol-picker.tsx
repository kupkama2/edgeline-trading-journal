/**
 * Picking what you traded.
 *
 * Four kinds of answer share one box, in the order they are actually wanted:
 * the instruments already in your log (you trade the same handful daily),
 * then the futures contracts the journal knows how to size, then every perp
 * the two venues list — the one the trade's account points at first — and
 * finally whatever you type that matches none of them, which is assumed to
 * be a crypto asset, because that is what a symbol this journal has never
 * seen almost always is.
 *
 * It stays a text field rather than becoming a dropdown. A dropdown would make
 * the unknown case a second-class citizen behind a "new…" option, and the
 * unknown case is a normal Tuesday: a token listed last week is not an
 * exception to be handled, it is a trade to be logged.
 *
 * Every contract row shows what one holds. That is the line of defence against
 * a wrong multiplier — reading "Micro Bitcoin · 0.1 BTC" before you commit is
 * how a bad table entry gets caught by a human instead of silently mispricing
 * the trade.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { CONTRACTS, type ContractSpec } from "@shared/symbols";
import { useBinanceSymbols, useHyperliquidSymbols } from "@/lib/data";
import { hlAssetFor, splitHlAsset } from "@shared/hyperliquid";
import { aliasOf } from "@shared/symbol-aliases";
import { pairForTradeWithFallback } from "@shared/binance";
import type { TradeWithTags } from "@shared/schema";
import type { Venue } from "@shared/hyperliquid";

type Group = "yours" | "contracts" | Venue;

interface Option {
  /** What goes in the field. */
  value: string;
  /** Right-hand detail: the contract's name, the pair, or how often you've traded it. */
  detail: string;
  group: Group;
}

/**
 * What you have traded, most recent first — and whether the journal can put a
 * price on it.
 *
 * This group is your own history and nothing else: a ticker is here because
 * you typed it once, not because any venue lists it. That is the right thing
 * for the top of a picker and it is also a trap, because a name appearing in
 * a list reads as a name the app knows about. It does not: pick one no venue
 * quotes and the trade logs perfectly, then never charts, never settles, and
 * never says why.
 *
 * So an instrument nothing can price says so, here, at the moment you are
 * choosing it. A futures contract is exempt — NQ has no crypto pair and is
 * not missing one.
 */
function fromHistory(trades: TradeWithTags[]): (Option & { contract: boolean })[] {
  const seen = new Map<string, { n: number; last: string; contract: boolean }>();
  for (const t of trades) {
    const contract = Boolean(t.contract?.trim());
    const key = (t.contract || t.symbol || "").trim().toUpperCase();
    if (!key) continue;
    const prev = seen.get(key);
    const last = t.entryTime ?? "";
    if (prev) {
      prev.n += 1;
      if (last > prev.last) prev.last = last;
    } else seen.set(key, { n: 1, last, contract });
  }
  return Array.from(seen.entries())
    .sort((a, b) => b[1].last.localeCompare(a[1].last))
    .map(([value, { n, contract }]) => ({
      value,
      detail: `${n} ${n === 1 ? "trade" : "trades"}`,
      group: "yours" as const,
      contract,
    }));
}

function contractDetail(c: ContractSpec): string {
  const size = c.unit ? `${c.pointValue} ${c.unit}` : `$${c.pointValue}/pt`;
  return `${c.label} · ${size}`;
}

const HEADING: Record<Group, string> = {
  yours: "Your instruments",
  contracts: "Futures contracts",
  binance: "Listed on Binance",
  hyperliquid: "Hyperliquid perps",
};

export function SymbolPicker({
  value,
  onChange,
  trades,
  venue = null,
  testId = "input-symbol",
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  trades: TradeWithTags[];
  /**
   * The venue the trade's account points at, when its name says. It only
   * RANKS — that venue's perps come first and carry the heading — so a
   * misread account costs a scroll and never changes what a symbol means.
   */
  venue?: Venue | null;
  testId?: string;
} & Omit<React.ComponentProps<typeof Input>, "value" | "onChange">) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  /*
   * Every pair Binance trades and every perp Hyperliquid lists, both cached
   * server-side.
   *
   * This is what turns "whatever you type is assumed to be crypto" into
   * knowing: the journal can now tell a real ticker from a typo, and — the
   * part that earns its keep — the Binance pair it resolves to is the same
   * one the outcome checker will read candles from. Picking the symbol from
   * this list is how a trade becomes one the market can answer for you.
   */
  const { data: pairs = [] } = useBinanceSymbols();
  const { data: hl = [] } = useHyperliquidSymbols();
  const home: Venue = venue ?? "binance";
  const away: Venue = home === "binance" ? "hyperliquid" : "binance";

  const all = useMemo<Option[]>(() => {
    /*
     * The same two resolvers the server prices trades with, so the picker
     * cannot promise a chart the settler will not deliver.
     */
    const hlCoins = hl.map((h) => {
      const { dex, coin } = splitHlAsset(h.name);
      return { name: coin, dex };
    });
    const resolves = (symbol: string) =>
      hlAssetFor(symbol, hlCoins) != null ||
      pairForTradeWithFallback({ symbol, contract: null }, pairs as any) != null;
    const mine = fromHistory(trades);
    const owned = new Set(mine.map((m) => m.value));
    const table = CONTRACTS
      // A contract already in your log is listed above under "yours"; showing
      // it twice would push the useful half of the list off the bottom.
      .filter((c) => !owned.has(c.root))
      .map((c) => ({ value: c.root, detail: contractDetail(c), group: "contracts" as const }));

    /*
     * The COIN, not the pair. What gets stored on a trade is the instrument —
     * LTC, never LTCUSDT — so offering the pair would have you pick one string
     * and watch a different one appear. One row per coin across both venues:
     * a coin on both is listed once, under the venue the account points at,
     * with the other venue in the hint. Binance rows arrive futures first, so
     * the first pair seen per coin is the perp when there is one.
     *
     * Hyperliquid's own spelling is kept in the hint (kPEPE) while the row's
     * value is upper-cased like every other symbol here, so typing "KP" finds
     * it and what lands on the trade matches the journal's one convention.
     */
    const onBinance = new Map<string, (typeof pairs)[number]>();
    for (const p of pairs) if (!onBinance.has(p.baseAsset)) onBinance.set(p.baseAsset, p);
    /*
     * Hyperliquid's list arrives qualified where a builder book lists the
     * coin — "vntls:WTIOIL" — because two books can list the same ticker and
     * the pair has to say which. A TRADE still stores the plain ticker, so
     * the row is keyed and valued by the coin and the book goes in the hint.
     *
     * Keyed the other way this picker offered "VNTLS:WTIOIL" as the symbol
     * itself, which typing "WTIOIL" does not even prefix-match, and picking
     * it would have written the book into the ticker.
     */
    const onHl = new Map<
      string,
      { name: string; maxLeverage: number | null; dex: string | null; books: number }
    >();
    for (const h of hl) {
      const { dex, coin } = splitHlAsset(h.name);
      const key = coin.toUpperCase();
      const had = onHl.get(key);
      // The venue's own universe wins the row when both list the ticker; a
      // builder book only fills a coin nothing else offers.
      if (!had || (had.dex && !dex)) {
        onHl.set(key, {
          name: coin,
          maxLeverage: h.maxLeverage ?? null,
          dex,
          books: (had?.books ?? 0) + 1,
        });
      } else {
        had.books += 1;
      }
    }

    /**
     * Where a ticker is listed, as one line — the same line whether the row
     * is one of yours or one the venue offers.
     *
     * It used to be built only inside the listed group, and an instrument in
     * your history was skipped there entirely to avoid a duplicate row. The
     * effect was that the instruments you actually trade were the ONLY ones
     * that never said where they live: GOLD read "1 trade" and nothing else,
     * which is indistinguishable from a string you once typed and the app has
     * never heard of. It is on a book; it just had no way to say so.
     */
    const venueDetail = (coin: string): { detail: string; group: Venue } | null => {
      const b = onBinance.get(coin);
      const h = onHl.get(coin);
      if (!b && !h) return null;
      const group: Venue =
        home === "hyperliquid" ? (h ? "hyperliquid" : "binance") : b ? "binance" : "hyperliquid";
      const detail =
        group === "hyperliquid"
          ? [
              h!.name !== coin ? h!.name : null,
              `HL perp${h!.maxLeverage ? ` ${h!.maxLeverage}×` : ""}`,
              /*
                Which book, when it is not the venue's own — an equity or a
                commodity perp is worth telling apart from a coin.

                Named only when there is one of them. Two books listing the
                same ticker is exactly the case the journal refuses to resolve
                on its own, so printing one book's name here would promise an
                answer the pair picker is about to ask you for.
              */
              h!.books > 1 ? `${h!.books} books` : h!.dex,
              b ? "Binance too" : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : [`${b!.symbol}${b!.market === "futures" ? " perp" : ""}`, h ? "HL too" : null]
              .filter(Boolean)
              .join(" · ");
      return { detail, group };
    };

    const listed: Option[] = [];
    const coins = Array.from(new Set(Array.from(onBinance.keys()).concat(Array.from(onHl.keys()))));
    for (const coin of coins) {
      // Still only once: yours carries the same detail now, so a second row
      // would say nothing new and push the rest off the bottom.
      if (owned.has(coin)) continue;
      const v = venueDetail(coin);
      if (!v) continue;
      listed.push({ value: coin, detail: v.detail, group: v.group });
    }
    return [
      /*
       * Your own rows, now saying where each one is listed — and, where it
       * matters, that it is not.
       *
       * Three states, and they are genuinely different: listed and resolvable
       * needs no comment; listed on more than one book cannot be resolved by
       * the journal and wants YOU to say which, which is a different thing
       * from unsupported; and listed nowhere means nothing will ever chart or
       * settle. Calling the middle one "no price feed" would be a lie about a
       * market that is quoted and tradeable.
       *
       * A futures contract is exempt throughout: NQ has no crypto pair and is
       * not missing one.
       */
      ...mine.map(({ contract, ...o }) => {
        if (contract) return o;
        const v = venueDetail(o.value);
        if (!v) return { ...o, detail: `${o.detail} · no price feed` };
        const detail = resolves(o.value)
          ? `${o.detail} · ${v.detail}`
          : `${o.detail} · ${v.detail} · pick a book`;
        return { ...o, detail };
      }),
      ...table,
      ...listed,
    ];
  }, [trades, pairs, hl, home]);

  const q = value.trim().toUpperCase();
  const matches = useMemo(() => {
    if (!q) return all.slice(0, 8);
    const starts = all.filter((o) => o.value.startsWith(q));
    const contains = all.filter((o) => !o.value.startsWith(q) && o.value.includes(q));
    // Thousands of pairs contain a two-letter string, so a plain "contains"
    // sweep buries your own instruments under alphabetical noise. Prefix
    // matches, and your history within them, come first; then the venue
    // this account trades on, then the other one.
    const rank = (o: Option) =>
      o.group === "yours" ? 0 : o.group === "contracts" ? 1 : o.group === home ? 2 : 3;
    // A name typed in full ("ANTHROPIC") puts its ticker first.
    const t = aliasOf(q);
    const named = t !== q ? all.filter((o) => o.value === t) : [];
    const rest = [...starts.sort((a, b) => rank(a) - rank(b)), ...contains.sort((a, b) => rank(a) - rank(b))].filter((o) => !named.includes(o));
    return [...named, ...rest].slice(0, 8);
  }, [all, q, home]);

  /*
   * "This is a new asset" is only worth saying once nothing matches at all.
   * Showing it while the list still has candidates — which "M" does, eight of
   * them — labels every half-typed contract as new and trains you to ignore
   * the one message that matters.
   */
  const isNew = q !== "" && matches.length === 0;

  useEffect(() => setActive(0), [q]);

  // Clicking away commits whatever is typed — the field is the source of
  // truth, and the list is only ever a shortcut into it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  return (
    <div className="relative" ref={boxRef}>
      <Input
        {...rest}
        value={value}
        onChange={(e) => {
          onChange(e.target.value.toUpperCase());
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!open || matches.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => (i + 1) % matches.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => (i - 1 + matches.length) % matches.length);
          } else if (e.key === "Enter") {
            // Only steal Enter when a suggestion is genuinely highlighted;
            // otherwise it belongs to the form.
            if (matches[active] && matches[active].value !== q) {
              e.preventDefault();
              pick(matches[active].value);
            } else setOpen(false);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        autoComplete="off"
        spellCheck={false}
        data-testid={testId}
      />

      {open && (matches.length > 0 || isNew) && (
        <div
          className="absolute z-50 mt-1 w-full min-w-[16rem] overflow-hidden rounded-md border border-border bg-popover shadow-lg"
          data-testid="symbol-suggestions"
        >
          {(["yours", "contracts", home, away] as const).map((group) => {
            const rows = matches.filter((m) => m.group === group);
            if (rows.length === 0) return null;
            return (
              <div key={group} data-testid={`symbol-group-${group}`}>
                <p className="px-2.5 pb-0.5 pt-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
                  {HEADING[group]}
                </p>
                {rows.map((o) => {
                  const i = matches.indexOf(o);
                  return (
                    <button
                      key={`${group}-${o.value}`}
                      type="button"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => pick(o.value)}
                      data-testid={`symbol-option-${o.value}`}
                      className={`flex w-full items-baseline gap-2 px-2.5 py-1.5 text-left transition-colors ${
                        i === active ? "bg-secondary" : ""
                      }`}
                    >
                      <span className="font-mono text-xs font-medium">{o.value}</span>
                      <span className="ml-auto truncate text-[11px] text-muted-foreground">
                        {o.detail}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}

          {isNew && (
            <p
              className="border-t border-border/60 px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground"
              data-testid="symbol-new-asset"
            >
              <span className="font-mono text-foreground">{q}</span> isn&apos;t a contract we
              know — logging it as a crypto asset, sized in USD.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
