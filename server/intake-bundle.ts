/** Offline preflight. No database, environment, provider, URL fetching or live intake imports. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parsedPostSchema } from "@shared/call-sheet-intake";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const instant = z.string().datetime({ offset: true });
const event = z.object({
  id, coach: id, kind: z.enum(["original","reply","edit","context"]),
  at: instant, receivedAt: instant, text: z.string().max(40000),
  parents: z.array(id), media: z.array(z.string().regex(/^[a-f0-9]{64}\.(?:png|jpg|webp)$/)),
  missingMedia: z.number().int().nonnegative(),
  baseline: z.object({ model:z.string().min(1), reading:parsedPostSchema }).strict().optional(),
}).strict();

function validImage(root: string, file: string) {
  try {
    const path = join(root, "media", file);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024 || stat.size < 12) return false;
    const bytes = readFileSync(path);
    const [digest, ext] = file.split(".");
    const header = ext === "jpg" ? bytes.toString("hex",0,3) === "ffd8ff"
      : ext === "png" ? bytes.toString("hex",0,8) === "89504e470d0a1a0a"
      : bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP";
    return header && createHash("sha256").update(bytes).digest("hex") === digest;
  } catch { return false; }
}

export function inspectBundle(root: string) {
  const file = join(root,"events.jsonl");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error("Invalid manifest");
  const events = new Map<string,z.infer<typeof event>>();
  const report = { events:0, invalid:0, missingParents:0, lateParents:0, missingImages:0,
    overLimit:0, noContent:0, withoutBaseline:0, comparable:0, edits:0, context:0 };
  for (const line of readFileSync(file,"utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = event.parse(JSON.parse(line));
      if (events.has(row.id) || Date.parse(row.receivedAt) < Date.parse(row.at)) throw Error();
      events.set(row.id,row);
    } catch { report.invalid++; }
  }
  report.events = events.size;
  if (!events.size) report.invalid++;
  for (const row of events.values()) {
    let complete = true;
    if (row.kind === "edit") report.edits++;
    if (row.kind === "context") report.context++;
    if ((row.kind === "reply" || row.kind === "edit") && !row.parents.length) {
      report.missingParents++;
      complete = false;
    }
    for (const key of row.parents) {
      const parent = events.get(key);
      if (!parent || parent.coach !== row.coach) {
        report.missingParents++;
        complete = false;
      } else if (Date.parse(parent.at) >= Date.parse(row.at) || Date.parse(parent.receivedAt) > Date.parse(row.receivedAt)) {
        report.lateParents++;
        complete = false;
      }
    }
    const valid = row.media.filter(name => lstatMedia(root) && validImage(root,name)).length;
    const missing = row.missingMedia + row.media.length - valid;
    report.missingImages += missing;
    if (row.media.length > 4) report.overLimit++;
    const empty = !valid && !row.text.trim();
    if (empty) report.noContent++;
    if (row.kind === "edit" || row.kind === "context") continue;
    if (!row.baseline) report.withoutBaseline++;
    else if (complete && !missing && !empty && row.media.length <= 4) report.comparable++;
  }
  return report;
}

function lstatMedia(root: string) {
  try { return lstatSync(join(root,"media")).isDirectory(); } catch { return false; }
}
