import type { ChannelMap, IntakePost } from "@shared/call-sheet-intake";

const webLinks = /https?:\/\/[^\s<>"']+/gi;
const trimLink = (s: string) => s.trim().replace(/^[<([]+|[>),.\];!]+$/g, "");
const discord = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const snapshot = /^\/x\/([a-zA-Z0-9]{8})\/?$/;
const png = /^\/snapshots\/[a-z0-9]\/([a-zA-Z0-9]{8})\.png$/i;

// Convert only static share links. No server fetches, redirects, cookies or
// present-day chart pages. The model provider loads the selected images.
function picture(raw: string, attachment: boolean): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname;
  const tv = host === "tradingview.com" || host === "www.tradingview.com";
  const id = (tv ? snapshot : host === "s3.tradingview.com" ? png : null)?.exec(u.pathname)?.[1];
  if (id) return `https://s3.tradingview.com/snapshots/${id[0].toLowerCase()}/${id}.png`;
  if (tv || host.endsWith(".tradingview.com")) return null;
  const direct = (discord.has(host) && u.pathname.startsWith("/attachments/")) || host === "i.imgur.com";
  if (!attachment && !(direct && /\.(png|jpe?g|gif|webp)$/i.test(u.pathname))) return null;
  u.hash = "";
  return u.href;
}

export function evidence(post: Pick<IntakePost, "text" | "imageUrls" | "links">) {
  const images = new Map<string, string>();
  const skipped = new Set<string>();
  const add = (raw: string, attachment: boolean) => {
    const url = picture(raw, attachment);
    if (!url) { skipped.add(raw); return; }
    // Discord serves one file from two hosts, signed differently.
    const u = new URL(url);
    const file = discord.has(u.hostname) ? u.pathname : url;
    if (!images.has(file)) images.set(file, url);
  };
  post.imageUrls.forEach(s => add(s, true));
  // Every picture of the post itself goes along.
  const whole = images.size <= 4 && !skipped.size;
  for (const raw of [...post.links, ...(post.text.match(webLinks) ?? [])]) {
    const link = trimLink(raw);
    if (!post.imageUrls.includes(link)) add(link, false);
  }
  const urls = Array.from(images.values()).slice(0, 4);
  const omitted = images.size - urls.length;
  const text = post.text.replace(webLinks, "").replace(/[\s<>()[\],.!]+/g, "");
  return { urls, sent: urls.length, skipped: skipped.size, omitted, whole, missing: !text && !urls.length };
}

const management = /\b(?:sl|tp\d*|stop(?:s|ped| loss)?|targets?|breakeven|break even|trim(?:med)?|clos(?:e|ed|ing)|cancel(?:led|ed)?|took profits?|scaled? out)\b/i;

// Opt-in only. A shared channel is an ordering barrier. Within each run of
// known coaches, promote the entire lead-up to a management message for
// that coach. Interleave ordinary posts to prevent starvation.
export function prioritize<T extends {post: IntakePost}>(pending: T[], channels: ChannelMap): T[] {
  const result: T[] = [];
  let block: T[] = [];
  const coach = (row: T) => channels[row.post.channelId]?.coach;
  function flush() {
    const last = new Map<string, number>();
    block.forEach((row, i) => {
      if (management.test(row.post.text.replace(webLinks, ""))) last.set(coach(row)!, i);
    });
    const sent = new Set<number>();
    let oldest = 0;
    for (const [i,row] of block.entries()) {
      if (sent.has(i) || i > (last.get(coach(row)!) ?? -1)) continue;
      result.push(row);
      sent.add(i);
      if (sent.size % 3 === 2) {
        while (sent.has(oldest)) oldest++;
        if (oldest < block.length) {
          result.push(block[oldest]);
          sent.add(oldest);
        }
      }
    }
    block.forEach((row,i) => { if (!sent.has(i)) result.push(row); });
    block = [];
  }
  for (const row of pending) {
    if (coach(row)) block.push(row);
    else { flush(); result.push(row); }
  }
  flush();
  return result;
}
