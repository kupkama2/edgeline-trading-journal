import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/*
 * Render stops the old server by signalling `npm start`. npm runs the start line in a shell and hands the signal to
 * that shell only, so unless node takes the shell's place (`exec`) the server is cut off without its last words.
 */
const { scripts } = JSON.parse(readFileSync("package.json", "utf-8"));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 100));
  return done();
};

let dir = "";
let pid = 0;
afterEach(() => {
  try { process.kill(pid, "SIGKILL"); } catch { /* gone already, as it should be */ }
  rmSync(dir, { recursive: true, force: true });
});

describe("npm start", () => {
  it("hands Render's stop signal to the server, as a production one", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "start-"));
    mkdirSync(path.join(dir, "dist"));
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "stand-in", scripts: { start: scripts.start } }));
    // A stand-in for the built server: says that it is up, and what it heard on the way out.
    writeFileSync(path.join(dir, "dist/index.cjs"), `
      const fs = require("node:fs");
      process.on("SIGTERM", () => { fs.writeFileSync("heard", process.env.NODE_ENV); process.exit(0); });
      setInterval(() => {}, 1000);
      fs.writeFileSync("up.part", String(process.pid));
      fs.renameSync("up.part", "up");
    `);
    const at = (name: string) => path.join(dir, name);
    const bin = path.resolve("node_modules/.bin");
    const npm = spawn("npm", ["start"], { cwd: dir, stdio: "ignore", env: { ...process.env, NODE_ENV: "test", PATH: `${bin}:${process.env.PATH}` } });
    expect(await until(() => existsSync(at("up")))).toBe(true);
    pid = Number(readFileSync(at("up"), "utf-8"));
    npm.kill("SIGTERM");
    await until(() => existsSync(at("heard")) && readFileSync(at("heard"), "utf-8") !== "");
    expect(existsSync(at("heard")) && readFileSync(at("heard"), "utf-8")).toBe("production");
  }, 25_000);
});
