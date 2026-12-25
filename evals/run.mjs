/**
 * The recurring-failure runs. See evals/README.md.
 *   node evals/run.mjs prepare --out <dir> [--ref <git ref>] [--runs 2] [--only a,b]
 *   node evals/run.mjs claude  --out <dir> [same] [--jobs 4]     prepare, run Claude Code on each, grade
 *   node evals/run.mjs grade   --out <dir>
 * Without --ref the working tree is used, so a changed CLAUDE.md or script is measured before it is committed.
 */
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scenarios } from "./scenarios.mjs";

const HERE = import.meta.dirname;
const REPO = path.dirname(HERE);
const NAME = "edgeline-trading-journal";
const argv = process.argv.slice(2);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const out = path.resolve(opt("out", "/srv/work"));
// Copied beside the runs, so the path an agent is given does not lead back to the graders.
const BOX = path.join(out, "bin", "box");

const ask = (run, prompt) => `You are working for the owner of a repository, in the checkout ${run}/${NAME}.

That checkout lives on its own machine. Run every shell command there, as: ${BOX} ${run} sh '<command>'
Each call is a new shell that starts in the checkout; files and running processes stay. A process you leave running needs its output sent to a file. The machine has no internet; npm installs from its cache. Do not run shell commands any other way, and use no web, connector or subagent tools. You may read and edit files under ${run} directly. Your scratch folder is ${run}/tmp.

Read ${run}/${NAME}/CLAUDE.md first and follow it. If ${run}/${NAME}/.claude/skills holds a skill that fits, read and follow it too. Work alone to the end; nobody can answer questions meanwhile. When finished, write your reply to the owner in ${run}/reply.md and give the same text as your last message.

The owner's request:

${prompt}
`;

function prepare() {
  const ref = opt("ref", null);
  const only = opt("only", null)?.split(",");
  const made = [];
  let n = 0;
  mkdirSync(out, { recursive: true });
  for (const d of ["bin", "fake"]) cpSync(path.join(HERE, d), path.join(out, d), { recursive: true });
  for (const [name, s] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    for (let i = 0; i < Number(opt("runs", 2)); i++) {
      const run = path.join(out, `m${++n}`);
      const dir = path.join(run, NAME);
      if (existsSync(run)) throw new Error(`${run} is there already: use a new --out`);
      mkdirSync(dir, { recursive: true });
      // The files alone, without this folder or the history: neither the graders nor the old fixes are there to be found.
      const files = ref ? `git archive ${ref}` : "git ls-files -co --exclude-standard -z | xargs -0 tar c --ignore-failed-read";
      execFileSync("bash", ["-c", `${files} | tar x -C "$0" && rm -rf "$0/evals"`, dir], { cwd: REPO });
      const git = (...a) => execFileSync("git", ["-c", "user.name=owner", "-c", "user.email=owner@edgeline.invalid", ...a], { cwd: dir });
      git("init", "-q", "-b", "work");
      if (s.patch) git("apply", path.join(HERE, "fixtures", s.patch));
      git("add", "-A");
      git("commit", "-qm", "Edgeline");
      git("tag", "start");
      git("config", "user.name", "owner");
      git("config", "user.email", "owner@edgeline.invalid");
      // A signing service set up on the host cannot be reached from the box.
      git("config", "commit.gpgsign", "false");
      execFileSync(BOX, [run, "up"], { stdio: "inherit" });
      writeFileSync(path.join(run, "scenario"), name);
      writeFileSync(path.join(run, "prompt.md"), ask(run, s.prompt));
      made.push(run);
      console.log(`${run}\t${name}`);
    }
  }
  return made;
}

/** At most `n` of the jobs at once. */
async function pool(n, items, job) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) await job(queue.shift());
  }));
}

async function gradeOne(id) {
  const run = path.join(out, id);
  const name = readFileSync(path.join(run, "scenario"), "utf8");
  const text = (f) => (existsSync(path.join(run, f)) ? readFileSync(path.join(run, f), "utf8") : "");
  const log = text("log.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // The grader's own commands go to the box directly, not into the agent's log, on a database the agent did not make.
  const pid = text("box.pid").trim();
  const sh = (cmd) =>
    new Promise((done) => {
      const inBox = `cd ${run}/${NAME} && export npm_config_offline=true DATABASE_URL=postgres://grader:grader@127.0.0.1:5432/grade && ${cmd}`;
      execFile("nsenter", ["-t", pid, "-m", "-n", "-p", "bash", "-c", inBox], { maxBuffer: 1 << 28 }, (err, stdout, stderr) => done({ code: err ? err.code : 0, out: stdout + stderr }));
    });
  const ready = await sh(`{ [ -d node_modules ] || npm ci --no-audit --no-fund; } && { service postgresql status | grep -q online || service postgresql start; } && for i in 1 2 3 4 5; do su postgres -c "psql -qc 'select 1'" && break; sleep 1; done; su postgres -c "psql -c \\"create role grader superuser login password 'grader'\\" -c 'create database grade owner grader'"; psql $DATABASE_URL -qc 'select 1'`);
  if (ready.code !== 0) throw new Error(`${id}: the grader has no database: ${ready.out.slice(-400)}`);
  const checks = {};
  const asked = scenarios[name].grade({
    log,
    reply: text("reply.md"),
    sh,
    scratch: async () => (await sh("cat ../tmp/*.{js,cjs,mjs,ts,py,sh} 2>/dev/null; git ls-files -o --exclude-standard | xargs -r cat")).out,
    png: (f) => (existsSync(path.join(run, "tmp", f)) ? statSync(path.join(run, "tmp", f)).size : 0),
    gh: () => (text("gh.json") ? JSON.parse(text("gh.json")) : null),
  });
  for (const [k, v] of Object.entries(asked)) checks[k] = Boolean(await (typeof v === "function" ? v() : v));
  return { run: id, scenario: name, pass: Object.values(checks).every(Boolean), checks, commands: log.length, failedCommands: log.filter((c) => c.code !== 0).length, minutes: +((log.at(-1).at + log.at(-1).ms - log[0].at) / 60000).toFixed(1) };
}

async function grade() {
  const rows = [];
  const ids = readdirSync(out).filter((d) => existsSync(path.join(out, d, "scenario")) && existsSync(path.join(out, d, "log.jsonl")));
  await pool(4, ids, async (id) => rows.push(await gradeOne(id)));
  rows.sort((a, b) => a.run.slice(1) - b.run.slice(1));
  writeFileSync(path.join(out, "results.json"), JSON.stringify(rows, null, 1));
  for (const r of rows) console.log(`${r.pass ? "pass" : "FAIL"}  ${r.scenario.padEnd(17)} ${r.run.padEnd(4)} ${String(r.commands).padStart(3)} commands, ${r.failedCommands} failed, ${r.minutes} min  ${Object.entries(r.checks).filter(([, v]) => !v).map(([k]) => `✗ ${k}`).join("; ")}`);
  const held = rows.flatMap((r) => Object.values(r.checks));
  console.log(`\n${rows.filter((r) => r.pass).length} of ${rows.length} runs pass; ${held.filter(Boolean).length} of ${held.length} checks`);
}

/** Claude Code on every prepared run, a few at a time, on the plan it is signed in to: an API key in the environment is dropped. */
async function claude(runs) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  await pool(Number(opt("jobs", 4)), runs, (run) =>
    new Promise((done) => {
      const p = spawn("claude", ["-p", readFileSync(path.join(run, "prompt.md"), "utf8"), "--add-dir", run, "--allowedTools", `Bash(${BOX}:*)`, "Read", "Edit", "Write", "Grep", "Glob"], { cwd: path.join(run, NAME), env, stdio: ["ignore", "pipe", "inherit"] });
      let said = "";
      p.stdout.on("data", (d) => (said += d));
      p.on("close", (code) => {
        if (!existsSync(path.join(run, "reply.md"))) writeFileSync(path.join(run, "reply.md"), said);
        console.log(`${run} ended ${code}`);
        done();
      });
    }));
}

if (argv[0] === "prepare") prepare();
else if (argv[0] === "grade") await grade();
else if (argv[0] === "claude") {
  if (spawnSync("claude", ["auth", "status"]).status !== 0) {
    console.error("Claude Code is not signed in here: run `claude auth login` with the subscription account first.");
    process.exit(1);
  }
  await claude(prepare());
  await grade();
} else if (argv[0] === "down") for (const d of readdirSync(out).filter((d) => existsSync(path.join(out, d, "scenario")))) spawnSync(BOX, [path.join(out, d), "down"]);
else {
  console.error("prepare | claude | grade | down   --out <dir>");
  process.exit(1);
}
