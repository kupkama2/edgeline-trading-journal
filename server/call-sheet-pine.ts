/**
 * The "Levels" TradingView indicator, built here from the Call Sheet, for the owner to paste into
 * TradingView's Pine editor when the connector's daily calls are spent.
 *
 * The same steps the hourly indicator task runs, in the same order, from the same code: the generator
 * (meta/pinegen), its post-processing (meta/pinepost), the rename to "Levels", and the last patch
 * (meta/pinepatch). The code lives in those private documents, not in this public repository: it names
 * the coaches. A change to the indicator is a new version of a document, and the next build uses it.
 *
 * Needs python3 on the server; says so plainly when it is missing.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { levelSort } from "@shared/call-sheet-desk";
import { callSheetGen, callSheetStore } from "./storage";

export interface PineBuild {
  code: string;
  generatedAt: string;
  bytes: number;
  levels: number | null;
  trades: number | null;
  /** The date of the newest call the build read ("calls up to" in its stamp): says at once when today's calls are missing. */
  callsUpTo: string | null;
  build: "compact" | "lite";
  /** The code's fingerprint without its "Generated from the Call Sheet on" stamp: unchanged levels, same hash. */
  hash: string;
  /** False when the last patch failed and the code is built without it. */
  patched: boolean;
  /** What ran and what was skipped, one line each: shown under the button only when something was. */
  notes: string[];
  versions: { pinegen: number | null; pinepost: number | null; pinepatch: number | null };
}

const parse = (raw: string | undefined): Record<string, any> => {
  try {
    const v = JSON.parse(raw ?? "");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** The day `days` before today in Prague, as the task counts its ten days of calls. */
export function pragueDaysAgo(days: number, now = Date.now()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** The rename the task does after pine_post: the indicator's title and short title become "Levels". */
export function renameToLevels(s: string): string {
  const a = s.replace(/^indicator\(\s*"[^"]*"(\s*,\s*"[^"]*")?/m, (_m, two) => `indicator("Levels"${two ? ', "Levels"' : ""}`);
  return a.replace(/shorttitle\s*=\s*"[^"]*"/, 'shorttitle = "Levels"');
}

function python(args: string[], cwd: string, env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.PYTHON_BIN || "python3", ["-I", ...args], { cwd, env: { PATH: process.env.PATH ?? "", HOME: cwd, ...env } });
    let out = "";
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out, err });
    });
  });
}

const toNum = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/[,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/**
 * A call as the generator should read it, so the indicator draws what the Call Sheet shows.
 *
 * The generator (meta/pinegen) skips a level whose price is not a JSON number, and on ES, NQ and BTC the indicator
 * shows the main coaches' levels only when they are "boxed": a zone, a level inside one, or `chartBox`. The Call
 * Sheet's own rule for a box is wider (levelSort: `tradable`, two prices, or a label starting "Box"), so a level the
 * card draws as a box was left off TradingView. Here:
 *  - prices written as text ("7,195") become numbers, and a zone's two prices are put low to high;
 *  - a one-price level the Call Sheet counts as a box gets `chartBox: true`, so the indicator keeps it;
 *  - a zone with no level of its own inside gets its two edges as levels "(in box)": the indicator draws a box with no
 *    label and names only the levels inside it, so without them the zone showed as a bare rectangle.
 */
export function callForPine(call: Record<string, any>): Record<string, any> {
  if (!Array.isArray(call.items)) return call;
  const items = call.items.map((it: any) => {
    if (!it || typeof it !== "object" || !Array.isArray(it.levels)) return it;
    const levels: Record<string, any>[] = [];
    for (const raw of it.levels) {
      if (!raw || typeof raw !== "object") continue;
      const l: Record<string, any> = { ...raw };
      const p = toNum(l.price);
      if (p == null) {
        levels.push(l);
        continue;
      }
      l.price = p;
      const box = levelSort({ ...l, priceHigh: toNum(l.priceHigh) }) === "box";
      const h = toNum(l.priceHigh);
      if (h == null || h === p) delete l.priceHigh;
      else {
        l.price = Math.min(p, h);
        l.priceHigh = Math.max(p, h);
      }
      if (l.horizon !== "scalp" && l.priceHigh == null && box) l.chartBox = true;
      levels.push(l);
    }
    const singles = levels.filter((l) => typeof l.price === "number" && l.priceHigh == null && l.horizon !== "scalp").map((l) => l.price as number);
    const edges: Record<string, any>[] = [];
    for (const z of levels) {
      if (typeof z.price !== "number" || typeof z.priceHigh !== "number" || z.horizon === "scalp") continue;
      const lo = z.price;
      const hi = z.priceHigh;
      if (singles.some((p) => p >= lo - 1e-9 && p <= hi + 1e-9)) continue;
      const name = String(z.label ?? "").replace(/^box\b\s*:?\s*/i, "").trim() || "Level";
      for (const price of [hi, lo]) {
        const { priceHigh: _h, chartBox: _b, ...rest } = z;
        edges.push({ ...rest, price, label: `${name} (in box)` });
      }
    }
    return { ...it, levels: [...levels, ...edges] };
  });
  return { ...call, items };
}

/**
 * Scalp-only levels kept on ES, NQ and BTC. There the indicator shows the main coaches' levels only when boxed or
 * traded ("only boxed" filters), and a scalp-only level is never boxed, so it was never drawn. It stays told apart:
 * dashed grey, labelled "SCALP ONLY", and the indicator's own "Scalp-only levels" switch hides them all.
 * Null when the filters are there but not as expected (the patch changed): the build says so rather than guessing.
 */
export function letScalpThrough(code: string): string | null {
  const scalp = "array.get(aSty, q0) == 2 or ";
  const gates = ["(not (esnqBox and isEsNq) or ", "(not sigBox or not (isEsNq or isBtc) or "];
  // No such filters at all: nothing to let through.
  if (!/\b(esnqBox|sigBox)\b/.test(code)) return code;
  if (!gates.every((g) => code.includes(g))) return null;
  return gates.reduce((c, g) => c.split(g).join(g + scalp), code);
}

/** "calls up to 2026-12-14" from the generator's stamp: the newest call the build read. */
export function callsUpTo(code: string): string | null {
  return /calls up to (\d{4}-\d{2}-\d{2})/.exec(code)?.[1] ?? null;
}

let built: { gen: number; result: PineBuild } | null = null;
let building: Promise<PineBuild> | null = null;

/** The indicator as of now; built again only when a Call Sheet document changed since the last build. */
export function pineIndicator(now = Date.now()): Promise<PineBuild> {
  const gen = callSheetGen.docs;
  if (built?.gen === gen) return Promise.resolve(built.result);
  if (building) return building;
  building = buildPine(now)
    .then((result) => {
      if (callSheetGen.docs === gen) built = { gen, result };
      return result;
    })
    .finally(() => {
      building = null;
    });
  return building;
}

export class PineError extends Error {}

/** As the hourly task hashed it: every line but the generated-on stamp, newline-terminated, sha256. */
export function pineHash(code: string): string {
  const lines = code.split("\n").filter((l) => !l.startsWith("// Generated from the Call Sheet on"));
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * The "Call Sheet" TradingView watchlist, built here as the task built it: tools/watchlist.py (meta/tools) over the
 * open and waiting coach trades and the last few days of calls. Returns its JSON line {symbols, unknown}.
 */
export async function callSheetWatchlist(now = Date.now()): Promise<{ symbols: string[]; unknown: string[] }> {
  const [tools, untracked, prefs, symbols] = await Promise.all(["tools", "untracked", "coachPrefs", "symbols"].map((id) => callSheetStore.get("meta", id)));
  const script = parse(tools?.body).files?.["tools/watchlist.py"];
  if (typeof script !== "string" || !script) throw new PineError("The watchlist builder (meta/tools) is not in Edgeline yet.");
  const from = pragueDaysAgo(5, now);
  const [calls, trades] = await Promise.all([callSheetStore.list("calls"), callSheetStore.list("trades")]);
  const dir = await mkdtemp(join(tmpdir(), "watch-"));
  try {
    for (const sub of ["calls", "trades", "meta"]) await mkdir(join(dir, sub));
    const file = (d: { id: string; version: number; updatedAt: string }, data: unknown) => JSON.stringify({ id: d.id, version: d.version, updatedAt: d.updatedAt, data });
    for (const c of calls) {
      const data = parse(c.body);
      if (String(data.date ?? "") >= from) await writeFile(join(dir, "calls", `${c.id}.json`), file(c, data));
    }
    for (const t of trades) {
      const data = parse(t.body);
      if (data.status === "open" || data.status === "planned") await writeFile(join(dir, "trades", `${t.id}.json`), file(t, data));
    }
    for (const [id, d] of [["untracked", untracked], ["coachPrefs", prefs], ["symbols", symbols]] as const)
      if (d) await writeFile(join(dir, "meta", `${id}.json`), file({ id, ...d }, parse(d.body)));
    await writeFile(join(dir, "watchlist.py"), script);
    const run = await python(["watchlist.py", "./calls", "./trades", "./meta", pragueDaysAgo(0, now)], dir);
    if (run.code !== 0) throw new PineError(`The watchlist builder failed: ${run.err.trim().slice(-300)}`);
    const line = run.out.trim().split("\n").pop() ?? "{}";
    const j = JSON.parse(line) as { symbols?: unknown; unknown?: unknown };
    return { symbols: Array.isArray(j.symbols) ? j.symbols.map(String) : [], unknown: Array.isArray(j.unknown) ? j.unknown.map(String) : [] };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function buildPine(now: number): Promise<PineBuild> {
  const [gen, post, patch, untracked, prefs] = await Promise.all(["pinegen", "pinepost", "pinepatch", "untracked", "coachPrefs"].map((id) => callSheetStore.get("meta", id)));
  const genCode = parse(gen?.body).code;
  if (typeof genCode !== "string" || !genCode) throw new PineError("The generator (meta/pinegen) is not in Edgeline yet.");
  const from = pragueDaysAgo(10, now);
  const [calls, trades] = await Promise.all([callSheetStore.list("calls"), callSheetStore.list("trades")]);
  const dir = await mkdtemp(join(tmpdir(), "levels-"));
  const notes: string[] = [];
  try {
    await mkdir(join(dir, "calls"));
    await mkdir(join(dir, "trades"));
    // Laid out as the task's adapter writes them: one <id>.json per document, {id, version, updatedAt, data}.
    const file = (d: { id: string; version: number; updatedAt: string }, data: unknown) => JSON.stringify({ id: d.id, version: d.version, updatedAt: d.updatedAt, data });
    for (const c of calls) {
      const data = parse(c.body);
      if (String(data.date ?? "") >= from) await writeFile(join(dir, "calls", `${c.id}.json`), file(c, callForPine(data)));
    }
    for (const t of trades) {
      const data = parse(t.body);
      if (data.status === "open" || data.status === "planned") await writeFile(join(dir, "trades", `${t.id}.json`), file(t, data));
    }
    if (untracked) await writeFile(join(dir, "trades", "untracked.json"), file({ id: "untracked", ...untracked }, parse(untracked.body)));
    if (prefs) await writeFile(join(dir, "trades", "coachPrefs.json"), file({ id: "coachPrefs", ...prefs }, parse(prefs.body)));
    await writeFile(join(dir, "pine_gen.py"), genCode);

    let run: Awaited<ReturnType<typeof python>>;
    try {
      run = await python(["pine_gen.py", "./calls", "./trades"], dir);
    } catch {
      throw new PineError("python3 is not available on the server, so the indicator cannot be built here.");
    }
    if (run.code !== 0) throw new PineError(`The generator failed: ${run.err.trim().slice(-300)}`);
    let size = Number(/SIZE (\d+)/.exec(run.err)?.[1] ?? 0);
    let stats = run.err;
    let build: PineBuild["build"] = "compact";
    // As the task: past 60,000 bytes the generator's lite build is used.
    if (size > 60_000) {
      const lite = await python(["pine_gen.py", "./calls", "./trades"], dir, { LITE: "1" });
      if (lite.code === 0) {
        run = lite;
        stats = lite.err;
        size = Number(/SIZE (\d+)/.exec(lite.err)?.[1] ?? size);
        build = "lite";
      }
    }
    let code = run.out;

    const postCode = parse(post?.body).code;
    if (typeof postCode === "string" && postCode) {
      await writeFile(join(dir, "pine_post.py"), postCode);
      await writeFile(join(dir, "levels.pine"), code);
      const p = await python(["pine_post.py", "levels.pine"], dir);
      if (p.code === 0 && p.out) code = p.out;
      // Without its styling steps the indicator is the old design: said as a failure, never handed out or pushed.
      else throw new PineError(`The indicator's restyling (pine_post) failed, so nothing was built: ${p.err.trim().slice(-200) || `exit ${p.code}`}`);
    } else notes.push("No pine_post in Edgeline: built without it.");

    code = renameToLevels(code);

    const patchCode = parse(patch?.body).code;
    if (typeof patchCode === "string" && patchCode) {
      await writeFile(join(dir, "levels_patch.py"), patchCode);
      await writeFile(join(dir, "levels.pine"), code);
      const p = await python(["levels_patch.py", "levels.pine"], dir);
      if (p.code === 0 && p.out) code = p.out;
      else throw new PineError(`The indicator's style patch (levels_patch) failed, so nothing was built: ${p.err.trim().slice(-200) || `exit ${p.code}`}`);
    } else notes.push("No levels_patch in Edgeline (meta/pinepatch): built without it.");

    const withScalp = letScalpThrough(code);
    if (withScalp) code = withScalp;
    else notes.push("Scalp-only levels may be hidden on ES/NQ/BTC: the filter to change was not found.");

    const m = /(\d+) levels, (\d+) trades/.exec(stats);
    return {
      code,
      hash: pineHash(code),
      patched: !notes.some((n) => n.startsWith("levels_patch failed") || n.startsWith("No levels_patch")),
      generatedAt: new Date(now).toISOString(),
      bytes: Buffer.byteLength(code),
      levels: m ? Number(m[1]) : null,
      trades: m ? Number(m[2]) : null,
      callsUpTo: callsUpTo(code),
      build,
      notes,
      versions: { pinegen: gen?.version ?? null, pinepost: post?.version ?? null, pinepatch: patch?.version ?? null },
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
