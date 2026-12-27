/** One authorized recording, a public replay, or a completed review. */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { publication, youtubeSource } from "../shared/video-evidence";
import { runReview, mediaEnvironment } from "./review-video";

export async function publish(review: unknown, title: string) {
  const body = JSON.stringify(publication.parse({review,title}));
  const token = process.env.CALL_SHEET_TOKEN;
  const site = new URL(process.env.EDGELINE_URL ?? "");
  if (!token || token.length < 24 || site.protocol !== "https:" || site.username || site.password ||
    site.pathname !== "/" || site.search || site.hash) throw Error("Configuration missing");
  const res = await fetch(site.origin+"/api/call-sheet/video-review",{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body,signal:AbortSignal.timeout(30000),redirect:"error",
  });
  if (!res.ok) throw Error("Publication failed");
  return res.json();
}

async function main() {
  process.umask(0o077);
  const [input,folder,source,...flags] = process.argv.slice(2);
  if (!input || !folder || !source || flags.some(s=>!["--download","--send"].includes(s))) throw Error("Usage");
  if (input==="publish") {
    if (flags.length || statSync(folder).size>2_000_000) throw Error("Invalid input");
    await publish(JSON.parse(readFileSync(folder,"utf8")),source);
    console.log("Review saved in Videos.");
    return;
  }
  const id = youtubeSource(input);
  let file=input;
  if (id) {
    if (source!=="yt_"+id && source!=="auto") throw Error("Unmatched id");
    mkdirSync(folder,{recursive:true});
    const dir=realpathSync(folder);
    const rel=relative(resolve(fileURLToPath(new URL("..",import.meta.url))),dir);
    if (rel!==".." && !rel.startsWith(".."+sep) && !/^[A-Za-z]:/.test(rel)) throw Error("Folder in checkout");
    file=join(dir,id+".mp4");
    if (!existsSync(file)) {
      if (!flags.includes("--download")) throw Error("Download not enabled");
      execFileSync("yt-dlp",["--ignore-config","--no-playlist","--no-overwrites","--match-filters",
        "!is_live & !is_upcoming & duration <= 21600","--max-filesize","8G",
        "-f","bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4]","--merge-output-format","mp4",
        "-o",file,"--","https://www.youtube.com/watch?v="+id],{stdio:"pipe",timeout:3600000,env:mediaEnvironment()});
    }
  } else if (flags.includes("--download") || !/^(?:local|dc)_[\w.-]{1,160}$/.test(source)) throw Error("Invalid source");
  await runReview(file,id?"yt_"+id:source,folder,flags.includes("--send"));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error("Stopped. Check the source, media tools, destination, credentials and any claimed clips before retrying. See script/coach-video.md.");
    process.exitCode=1;
  });
}
