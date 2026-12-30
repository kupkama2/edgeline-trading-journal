/** Who opened a trade: the owner himself, a coach's call sent for him, or he for a coach's call. Told in the same words wherever trades are listed. */
import type { AccountCell, Ref } from "./accounts";

export interface Opener {
  me?: boolean;
  coach?: string;
}
/** A call of the owner's own is nobody else's. */
const coachOf = (source?: string) => (source && source !== "you" && !source.startsWith("me-") ? source : undefined);
export const opener = (source: string | undefined, mine?: boolean): Opener => {
  const coach = coachOf(source);
  return { ...(mine || !coach ? { me: true } : {}), ...(coach ? { coach } : {}) };
};
/** Without what stands in brackets after a name. */
export const plainName = (name: string): string => name.replace(/\s*\(.*\)\s*$/, "") || name;

export function openerText(who: Opener[], name: (coach: string) => string): string {
  const say = (o: Opener) => {
    const coach = o.coach && plainName(name(o.coach));
    return o.me ? (coach ? `Me, from ${coach}` : "Me") : coach ?? "Coach";
  };
  // The coach is named once where his call was sent for the owner too.
  const sent = who.flatMap((o) => (!o.me && o.coach ? [o.coach] : []));
  return Array.from(new Set(who.map((o) => say(o.me && o.coach && sent.includes(o.coach) ? { me: true } : o)))).join(" + ");
}
/** Who opened it and on which accounts: one part when that is the same on all of them. */
export function openedParts(on: { where: string; who: Opener[] }[], name: (coach: string) => string): { who: string; where: string[] }[] {
  const group = (say: (who: Opener[]) => string) => {
    const by = new Map<string, string[]>();
    for (const x of on) {
      const says = say(x.who);
      if (!by.get(says)?.includes(x.where)) by.set(says, [...(by.get(says) ?? []), x.where]);
    }
    return Array.from(by, ([who, where]) => ({ who, where }));
  };
  const all = group((who) => openerText(who, name));
  if (all.length === 1) return all;
  // The coach is named once where his call was sent for the owner too.
  const sent = new Set(on.flatMap((x) => x.who.flatMap((o) => (!o.me && o.coach ? [o.coach] : []))));
  return group((who) => openerText(who.map((o) => (o.me && o.coach && sent.has(o.coach) ? { me: true } : o)), name));
}
/** In a few words for all the accounts it is on; where they differ, each account with its own. `where`: the accounts, when one word holds for all. */
export function openedText(on: { where: string; who: Opener[] }[], name: (coach: string) => string): { who: string; where: string } {
  const parts = openedParts(on, name);
  if (parts.length === 1) return { who: parts[0].who, where: parts[0].where.join(" + ") };
  return { who: parts.map((p) => `${p.who} on ${p.where.join(" + ")}`).join(" · "), where: "" };
}
/** On one account of the board: its own trades there. */
export const cellOpeners = (source: string, c: Pick<AccountCell, "refs">): Opener[] => (c.refs ?? []).map((r: Ref) => opener(source, r.mine));
