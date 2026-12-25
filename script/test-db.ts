import { execFileSync, spawn } from "node:child_process";
import { chownSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * The tests with a database: `npm run test:db`, or `npm run test:db -- tests/demo.test.ts` for some.
 * Without DATABASE_URL the tests that need one are skipped. This starts an empty Postgres of its own on
 * a free port, runs vitest against it, then stops and deletes it, so two runs at once never meet.
 */

/** Where initdb and pg_ctl are: Debian keeps them off the PATH, one folder per version. */
function binaries(): string | null {
  const debian = "/usr/lib/postgresql";
  const versions = existsSync(debian) ? readdirSync(debian).sort((a, b) => Number(b) - Number(a)) : [];
  const folders = [...versions.map((v) => path.join(debian, v, "bin")), ...(process.env.PATH ?? "").split(path.delimiter)];
  return folders.find((dir) => existsSync(path.join(dir, "initdb")) && existsSync(path.join(dir, "pg_ctl"))) ?? null;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

// Stopped halfway, at any point: vitest is stopped and waited for, so the database is still cleared away.
let stopped: NodeJS.Signals | null = null;
let stop = (_: NodeJS.Signals): void => {};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopped = signal;
    stop(signal);
  });

const vitest = (url: string) =>
  new Promise<number>((resolve, reject) => {
    const args = [path.resolve("node_modules/vitest/vitest.mjs"), "run", ...process.argv.slice(2)];
    const child = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
    if (stopped) child.kill(stopped);
    stop = (signal) => child.kill(signal);
    child.once("error", reject).once("exit", (code) => resolve(code ?? 1));
  });

async function main(): Promise<number> {
  if (process.env.DATABASE_URL) return vitest(process.env.DATABASE_URL);
  const bin = binaries();
  if (!bin) {
    console.error("No Postgres on this machine: install it, or set DATABASE_URL to an empty test database.");
    return 1;
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "edgeline-test-db-"));
  // Postgres refuses to run as root, so there it runs as the postgres user.
  const id = (flag: string) => Number(execFileSync("id", [flag, "postgres"], { encoding: "utf8" }));
  const as = process.getuid?.() === 0 ? { uid: id("-u"), gid: id("-g") } : {};
  if (as.uid !== undefined) chownSync(dir, as.uid, as.gid);
  const data = path.join(dir, "data");
  const run = (cmd: string, args: string[]) => execFileSync(path.join(bin, cmd), args, { ...as, cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  let started = false;
  try {
    run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-sync"]);
    const port = await freePort();
    run("pg_ctl", ["-D", data, "-w", "-l", path.join(dir, "log"), "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "start"]);
    started = true;
    return await vitest(`postgres://postgres@127.0.0.1:${port}/postgres`);
  } finally {
    if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then((code) => process.exit(code));
