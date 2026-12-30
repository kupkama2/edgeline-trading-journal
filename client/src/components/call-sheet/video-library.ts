import { youtubeSource } from "@shared/video-evidence";
import type { CallDoc } from "@shared/call-sheet-view";
import type { VideoDoc } from "@shared/call-sheet-stats";

/** Keep the stored call with its chart link. A different direction or different wording is independent evidence. */
export function extraSignals(signals: VideoDoc["signals"], shown: { instrument?: string; bias?: string; context: string }[]) {
  if (!Array.isArray(signals)) return [];
  return signals.filter(s => !s.instrument || !s.text || !shown.some(i =>
    i.instrument === s.instrument && i.context === s.text && (!s.bias || i.bias === s.bias)
  ));
}

function sourceKey(url: string) {
  const id = youtubeSource(url);
  return id ? "yt:" + id : "url:" + url;
}

function sources(video: VideoDoc) {
  return [video.url, video.editUrl, video.discordUrl].filter((u): u is string => !!u);
}

/** Match a stream to a call in both views. Never borrow a different stream
 * from the same day when the post has an explicit link. */
export function videoLookup(videos: VideoDoc[]) {
  const index = new Map<string, VideoDoc | null>();
  for (const v of videos) {
    if (!v.source) continue;
    const keys = new Set(sources(v).map(sourceKey));
    if (v.date) keys.add("day:" + v.date);
    for (const key of Array.from(keys)) {
      const byCoach = v.source + "\0" + key;
      index.set(byCoach, index.has(byCoach) ? null : v);
    }
  }
  return (call: CallDoc) => {
    const key = call.link ? sourceKey(call.link) : call.format === "video" && call.date ? "day:" + call.date : null;
    return key ? index.get(call.source + "\0" + key) ?? undefined : undefined;
  };
}

export function callsByVideo(calls: CallDoc[], videos: VideoDoc[]) {
  const find = videoLookup(videos);
  const links = new Map<string, CallDoc | null>();
  const dates = new Map<string, CallDoc | null>();
  // A direct link outranks a date match. Multiple candidates at the
  // same priority are ambiguous, so leave the video summary on its own.
  for (const call of calls) {
    const v = find(call);
    if (!v) continue;
    const map = call.link ? links : dates;
    map.set(v.id, map.has(v.id) ? null : call);
  }
  const index = new Map<string, CallDoc>();
  for (const v of videos) {
    const call = (links.has(v.id) ? links : dates).get(v.id);
    if (call) index.set(v.id, call);
  }
  return index;
}

/** A pasted YouTube link selects that recording, even with a timestamp
 * or a different URL format. Free text can span presenter, market and title. */
export function videoSearch(query: string) {
  const raw = query.trim();
  const id = youtubeSource(raw);
  const words = raw.toLowerCase().split(/\s+/);
  return (v: VideoDoc, coach: string, call?: CallDoc) => {
    if (!raw) return true;
    if (id) return sources(v).some(link => youtubeSource(link) === id);
    if (/^https:\/\//i.test(raw)) return sources(v).includes(raw) || v.tzSummaryUrl === raw;
    const fields = [v.title, v.source, v.who, coach, v.date, v.at, v.tldr, v.tzSummary, v.verdict,
      call?.headline,
      ...(Array.isArray(v.signals) ? v.signals.flatMap(s => [s.instrument, s.text]) : []),
      ...(call?.items ?? []).flatMap(i => [i.instrument, i.context, i.plan]),
    ].join(" ").toLowerCase();
    return words.every(w => fields.includes(w)) || sources(v).some(link => link.includes(raw));
  };
}
