/**
 * The original posts behind calls another reader made. The hourly task reads the coaches' channels itself and
 * writes finished calls and trades; here it leaves the posts it read, and what it took each for, as a record only.
 */
import * as z from "zod";
import { intakePostSchema, parsedPostSchema, type StoredPost } from "./call-sheet-intake";
import { isInferred } from "./call-sheet-trades";
import type { CallDoc, CoachTrade } from "./call-sheet-view";

const messageId = z.string().regex(/^\d{15,22}$/);
const instant = z.string().datetime({ offset: true });
/** What the task took a post for. "update" is a word on a trade already saved: no reading of its own to compare. */
export const VERDICTS = ["call", "trade", "update", "video", "noise"] as const;

export const archiveSchema = z.object({
  posts: z.array(intakePostSchema.omit({ source: true }).extend({
    messageId, receivedAt: instant,
    coach: z.string().max(64).optional(),
    /** Pictures the task saw and cannot send a link for. */
    missingImages: z.number().int().min(0).max(100).optional(),
  })).max(200).default([]),
  verdicts: z.array(z.object({ messageId, kind: z.enum(VERDICTS) })).max(200).default([]),
  model: z.string().max(100).optional(),
}).refine((b) => b.posts.length + b.verdicts.length > 0, "Nothing to keep");
export type ArchivedPost = z.infer<typeof archiveSchema>["posts"][number];

/** Whether a call or trade came from this message: by the post it names, else by its link. The message is a link's last part; before it stands the channel, and a thread's channel has the id of the message that opened it. */
const from = (d: object, id: string) => {
  const { postId, link } = d as { postId?: unknown; link?: unknown };
  if (typeof postId === "string") return postId === `discord__${id}`;
  return typeof link === "string" && new RegExp(`/${id}/?(?:[?#].*)?$`).test(link.trim());
};
const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const KINDS = new Set(["support", "resistance", "target", "pivot", "zone"]);

const BIAS: Record<string, string> = { bullish: "bullish", long: "bullish", bearish: "bearish", short: "bearish", "two-sided": "two-sided", range: "two-sided", neutral: "none", none: "none" };
/**
 * The hourly task sometimes writes a bias in words ("bullish, very selective"). It is taken when it opens with one way
 * and what follows names no other and takes nothing back; "long" and "short" only by themselves ("short term bullish").
 * Any other is left as it is, and then no reading is kept: a wrong one would never be put right.
 */
function biasOf(v: unknown): unknown {
  if (v == null) return "none";
  const said = typeof v === "string" ? /^(bullish|bearish)\b(?![-/])(.*)$|^(long|short|two-sided|range|neutral|none)(?:$|\s*[,;:(](.*)$)/is.exec(v.trim()) : null;
  const rest = said?.[2] ?? said?.[4] ?? "";
  if (!said || /bull|bear|long|short|neutral|two.?sided|rang|invalid|\b(?:not?|now|was|until|unless|if)\b/i.test(rest)) return v;
  return BIAS[(said[1] ?? said[3]).toLowerCase()];
}

/** A call document's items from this message. The day's own link stands for them only when none names its own: beside one that does, an item without a link could be from any post. */
function ownItems(c: CallDoc, id: string) {
  const items = list(c.items);
  return items.some((i) => [i.link, (i as { postId?: unknown }).postId].some((x) => typeof x === "string")) ? items.filter((i) => from(i, id)) : from({ link: c.link }, id) ? items : [];
}

/** Whether anything saved points to this message, also a day's call whose items cannot be told apart. */
export const isLinked = (id: string, calls: CallDoc[], trades: CoachTrade[]): boolean =>
  calls.some((c) => from({ link: c.link }, id) || list(c.items).some((i) => from(i, id))) || trades.some((t) => from(t, id));

/** What was saved from this one message, in the shape a parsed post has. Null when nothing links to it, empty when what does cannot be put in that shape. */
export function readingOf(id: string, calls: CallDoc[], trades: CoachTrade[]): StoredPost["reading"] | null {
  const items = calls.flatMap((c) => ownItems(c, id).map((i) => ({
    instrument: i.instrument, bias: biasOf(i.bias), context: text(i.context, 1200) ?? "",
    levels: list(i.levels).filter((l) => price(l.price) != null && l.inferred !== true && l.confidence !== "check").slice(0, 30).map((l) => ({
      kind: KINDS.has(String(l.kind)) ? l.kind : "pivot", label: text(l.label, 160) ?? "", price: l.price, priceHigh: price(l.priceHigh),
    })),
  })));
  const taken = trades.filter((t) => from(t, id)).map((t) => {
    // A price worked out for him is not one he gave.
    const given = (k: "entry" | "stop" | "target") => (isInferred(t, k) ? undefined : price(t[k]));
    // The edges of a range are his, however its middle was come by.
    const zone = Array.isArray(t.entryZone) && t.entryZone.length === 2 ? t.entryZone.map(price) : [];
    return {
      instrument: t.instrument, side: t.side ?? t.direction, status: t.status, entry: zone[0] ?? given("entry"), entryHigh: zone[1],
      stop: given("stop"), target: given("target"), r: price(t.r), invalidation: text(t.invalidation, 600), headline: text(t.headline, 200),
    };
  });
  if (!items.length && !taken.length) return null;
  const out = parsedPostSchema.safeParse({ kind: taken.length ? "trade" : "call", items, trades: taken });
  return out.success ? { items: out.data.items, trades: out.data.trades } : { items: [], trades: [] };
}
