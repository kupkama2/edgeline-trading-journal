import express, { type Express, type Request, type Response } from "express";
import { coachForPost, postDocId, type ChannelMap, type CoachName, type StoredPost } from "@shared/call-sheet-intake";
import { archiveSchema, isLinked, readingOf, type ArchivedPost } from "@shared/post-archive";
import { bearerOnly } from "./bearer";
import { callSheetStore as store } from "./storage";

/**
 * Store-only. This file must not import the reader, the call writes, Pilot or Propr: a post kept here is
 * evidence of a reading that already happened, never something to read or trade. Its status, "archived", is one
 * the reader does not take, and the intake leaves such a post alone when it sees the message again.
 */
const parse = <T>(body?: string): T | null => {
  try { return body ? JSON.parse(body) : null; } catch { return null; }
};
const keyOf = (messageId: string) => postDocId({ source: "backfill", messageId });

async function keep({ coach, missingImages, ...post }: ArchivedPost, channels: ChannelMap, sources: Record<string, CoachName>, now: string): Promise<"stored" | "same" | "left"> {
  const id = keyOf(post.messageId);
  const fresh: StoredPost = {
    ...post, source: "backfill", status: "archived",
    coach: coach && Object.hasOwn(sources, coach) ? coach : coachForPost(post, channels, sources),
    ...(missingImages ? { missingImages } : {}),
  };
  if (await store.addPost(id, JSON.stringify(fresh), now)) return "stored";
  const row = await store.get("posts", id);
  const old = parse<StoredPost>(row?.body);
  // One the intake holds is the intake's: it may be waiting to be read.
  if (!row || old?.status !== "archived") return "left";
  if (old.result) return "same";
  // Pulled again before it was judged. Words he changed since or that came in late, and a picture drawn late, are taken;
  // the rest stays as it was, and so does when it first came.
  const reworded = Date.parse(post.editedAt ?? "") > Date.parse(old.editedAt ?? old.postedAt) && post.text !== old.text;
  const words = reworded || post.text.length > old.text.length;
  // The most pictures any pull saw, and the links of whichever kept more of them.
  const had = old.imageUrls.length + (old.missingImages ?? 0);
  const total = Math.max(had, post.imageUrls.length + (missingImages ?? 0));
  if (!words && total === had && post.imageUrls.length <= old.imageUrls.length) return "same";
  const imageUrls = post.imageUrls.length >= old.imageUrls.length ? post.imageUrls : old.imageUrls;
  const next: StoredPost = {
    ...old, ...(words ? { text: post.text, links: post.links, ...(reworded ? { editedAt: post.editedAt } : {}) } : {}),
    imageUrls, missingImages: total - imageUrls.length || undefined,
  };
  return (await store.finishPost(id, row.version, JSON.stringify(next), now)) ? "stored" : "left";
}

export function registerPostArchive(app: Express): void {
  /** The hourly task's record: the posts as it read them, and after its run what it took each for. */
  app.post("/api/call-sheet/archive", bearerOnly("CALL_SHEET_TOKEN"), express.json({ limit: "25mb" }), async (req: Request, res: Response) => {
    const body = archiveSchema.safeParse(req.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      return res.status(400).json({ message: `Send {posts, verdicts}: ${issue?.path.join(".")} ${issue?.message}`.slice(0, 300) });
    }
    try {
      const { posts, verdicts, model } = body.data;
      const now = new Date().toISOString();
      const count = { stored: 0, same: 0, left: 0, judged: 0, unjudged: [] as string[], noReading: [] as string[] };
      if (posts.length) {
        const channels = parse<{ channels?: ChannelMap }>((await store.get("meta", "channels"))?.body)?.channels ?? {};
        const sources = parse<{ sources?: Record<string, CoachName> }>((await store.get("meta", "sources"))?.body)?.sources ?? {};
        for (const p of posts) count[await keep(p, channels, sources, now)]++;
      }
      if (verdicts.length) {
        const [calls, trades] = await Promise.all(["calls", "trades"].map(async (c) => (await store.list(c)).flatMap((d) => {
          const doc = parse<any>(d.body);
          return doc ? [{ ...doc, id: d.id }] : [];
        })));
        for (const v of verdicts) {
          const id = keyOf(v.messageId);
          const row = await store.get("posts", id);
          const post = parse<StoredPost>(row?.body);
          const reading = readingOf(v.messageId, calls, trades);
          const writes = reading ? reading.items.length + reading.trades.length : 0;
          const read = v.kind === "call" || v.kind === "trade";
          // Judged before its call or trade was saved or linked: the same word again brings the reading.
          const late = post?.result?.kind === v.kind && read && !post.reading;
          // The first word on a post stands: a later run sees the same message again and only knows it is handled.
          // One called noise that a saved call or trade links to is a contradiction, and is left without a verdict.
          if (!row || post?.status !== "archived" || (post.result && !late) || (v.kind === "noise" && isLinked(v.messageId, calls, trades))) {
            if (!post?.result) count.unjudged.push(v.messageId);
            continue;
          }
          const judged: StoredPost = {
            ...post, model: model ?? "hourly task", parsedAt: now, finishedAt: now,
            ...(reading && writes && read ? { reading } : {}),
            result: { kind: v.kind, writes },
          };
          if (read && !writes) count.noReading.push(v.messageId);
          if (late && !writes) continue;
          if (await store.finishPost(id, row.version, JSON.stringify(judged), now)) count.judged++;
          else count.unjudged.push(v.messageId);
        }
      }
      res.json(count);
    } catch (err) {
      console.error(`[archive] ${String((err as Error)?.message ?? err).slice(0, 200)}`);
      res.status(500).json({ message: "The posts could not be kept." });
    }
  });
}
