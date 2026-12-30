import { useVenues, forTrade, VenueBadges } from "./venue-links";
import { useQuery } from "@tanstack/react-query";
import { CALL_LINKS } from "@/components/propr-act";
import { useLayout } from "@/lib/layout";
import { usePublicMode } from "@/lib/public-mode";
import type { CallLink, CallLinks as Links, LinkState } from "@shared/call-audit";
import type { CoachTrade } from "@shared/call-sheet-view";
import { entryText } from "@shared/call-sheet-trades";
import { tradeReading } from "@shared/trade-reading";

export const LINK_WORD: Record<LinkState, string> = {
  waiting: "waiting", order: "order out", open: "open", closed: "closed", unfilled: "not filled", skipped: "skipped", sent: "sent", off: "off", none: "not in",
};
type Venue = keyof Links;
const NAME: Record<Venue, string> = { pilot: "Pilot", propr: "Propr" };

/** V5 only, as its rows are. Asked again while the page is open. One place asks: a row each would be hundreds of clocks. */
export function useCallLinksClock() {
  useVenues(true);
  const { isPublic } = usePublicMode();
  const focus = useLayout().version === "v5";
  useQuery<Links>({ queryKey: CALL_LINKS, enabled: focus && !isPublic, refetchInterval: 30_000, refetchOnWindowFocus: true });
}

/** One call in Pilot and Propr. Undefined where nothing is known: not read yet, no record kept, or a visitor looking. */
export function useCallLink(id: string): Partial<Record<Venue, CallLink>> {
  const { isPublic } = usePublicMode();
  const focus = useLayout().version === "v5";
  const { data } = useQuery<Links, Error, Partial<Record<Venue, CallLink>>>({
    queryKey: CALL_LINKS, enabled: focus && !isPublic, staleTime: 30_000,
    // A row is drawn anew only when its own call changes.
    select: (d) => ({ ...(d.pilot && { pilot: d.pilot[id] ?? { state: "none" } }), ...(d.propr && { propr: d.propr[id] ?? { state: "none" } }) }),
  });
  return isPublic ? {} : data ?? {};
}

/** The trade's own row in Pilot or Propr. Only a state that has a row there gets a link. */
export const recordHref = (venue: Venue, id: string): string => `#/calls/${venue}/${encodeURIComponent(`trade:${id}`)}`;
export const hasRow = (venue: Venue, l: CallLink | undefined): boolean => !!l && (["waiting", "open", "closed"].includes(l.state) || l.state === (venue === "pilot" ? "unfilled" : "order"));

/** What is waited for, or how it ended. The paper record keeps no words of the condition: they are the call's. */
export function linkWhy(venue: Venue, l: CallLink, t?: CoachTrade): string {
  if (venue === "pilot" && l.state === "waiting" && t) return (l.cond && tradeReading(t).check) || (entryText(t) ? `price at ${entryText(t)}` : "");
  return l.why ?? "";
}

/** A ring drawn in dashes waits, a whole one is an order out, a full one is on. Nothing for what is over or was never in. */
export const Mark = ({ state }: { state: LinkState }) =>
  state === "waiting" || state === "order" || state === "open" ? <i aria-hidden className={`h-2 w-2 shrink-0 rounded-full border border-current ${state === "waiting" ? "border-dashed" : state === "open" ? "bg-current" : ""}`} /> : null;

/**
 * Whether a call is in Pilot and in Propr, and how it stands there: words on its row, which opens the call itself.
 * `linked`, outside a row that is a button, each opens its trade. `quiet` says nothing of a record it is not in.
 */
export function CallLinks({ id, t, linked, quiet }: { id: string; t?: CoachTrade; linked?: boolean; quiet?: boolean }) {
  const links = useCallLink(id);
  const personal = forTrade(useVenues().rows, id);
  const known = (["pilot", "propr"] as const).flatMap((venue) => (links[venue] ? [{ venue, l: links[venue]! }] : []));
  const out = known.filter((x) => x.l.state === "none");
  const list = known.filter((x) => x.l.state !== "none");
  if (!personal.length && (!known.length || (quiet && !list.length))) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2.5 text-[11px] font-normal text-muted-foreground" data-testid={`call-links-${id}`}>
      {list.map(({ venue, l }) => {
        const why = linkWhy(venue, l, t);
        const live = l.state === "order" || l.state === "open";
        const body = <><Mark state={l.state} />{NAME[venue]} {LINK_WORD[l.state]}</>;
        const cls = `inline-flex items-center gap-1 whitespace-nowrap ${live ? "text-foreground" : ""}`;
        return linked && hasRow(venue, l)
          ? <a key={venue} href={recordHref(venue, id)} title={why || undefined} className={`${cls} hover:underline`}>{body}</a>
          : <span key={venue} title={why || undefined} className={cls}>{body}</span>;
      })}
      <VenueBadges rows={personal} linked={linked}/>
      {!personal.length && !quiet && out.length > 0 && <span className="whitespace-nowrap">Not in {out.map((x) => NAME[x.venue]).join(" or ")}</span>}
    </span>
  );
}
