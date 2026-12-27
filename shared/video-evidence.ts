import * as z from "zod";

export function youtubeSource(raw?: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
    const host = u.hostname.replace(/^(www|m)\./, "");
    const id = host === "youtu.be" ? u.pathname.slice(1) : host !== "youtube.com" ? null :
      u.pathname === "/watch" ? u.searchParams.get("v") : /^\/(?:live|embed|shorts)\/([^/]+)/.exec(u.pathname)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

export const moment = z.object({
  seconds: z.number().int().nonnegative(),
  instrument: z.string().max(30),
  kind: z.enum(["context","conditional","entry","management","exit","example","unclear"]),
  evidence: z.enum(["speech","chart","both"]),
  note: z.string().trim().min(1).max(500),
}).strict();

export const reviewFile = z.object({
  version: z.literal(1), source: z.string().min(1).max(200), model: z.literal("gpt-6.3-astra"),
  duration: z.number().positive().max(24*3600),
  moments: z.array(moment).max(5000),
}).strict().refine(r => r.moments.every(m => m.seconds < r.duration), "Timestamp outside recording");

export type VideoReview = z.infer<typeof reviewFile>;
export function clockTime(seconds: number) {
  return [Math.floor(seconds/3600), Math.floor(seconds/60)%60, Math.floor(seconds%60)]
    .map(n => String(n).padStart(2,"0")).join(":");
}

export const publication = z.object({
  title: z.string().trim().min(1).max(180),
  review: reviewFile,
}).strict()
  // Postgres can't read these back, and one such row would take the whole list down.
  .refine(v => ![v.title, v.review.source, ...v.review.moments.flatMap(m => [m.instrument, m.note])].some(s => /\0|\p{Surrogate}/u.test(s)))
  .refine(v => /^(?:yt_[\w-]{11}|(?:dc|local)_[\w.-]{1,160})$/.test(v.review.source));
