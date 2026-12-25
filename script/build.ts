import { build as esbuild } from "esbuild";
import { build as viteBuild } from "vite";
import { rm, readFile, readdir, writeFile } from "node:fs/promises";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { compressible } from "../server/precompressed";

const brotli = promisify(zlib.brotliCompress);

// server deps to bundle to reduce openat(2) syscalls
// which helps cold start times
const allowlist = [
  "@google/generative-ai",
  "axios",
  "cors",
  "date-fns",
  "drizzle-orm",
  "drizzle-zod",
  "express",
  "express-rate-limit",
  "express-session",
  "fflate",
  "jsonwebtoken",
  "memorystore",
  "multer",
  "nanoid",
  "nodemailer",
  "openai",
  "passport",
  "passport-local",
  "stripe",
  "uuid",
  "ws",
  "xlsx",
  "zod",
  "zod-validation-error",
];

async function buildAll() {
  await rm("dist", { recursive: true, force: true });

  console.log("building client...");
  await viteBuild();

  /*
   * A brotli copy beside each built script and style, made once here at the
   * slowest, smallest setting, so the server hands it out as it lies
   * (server/precompressed.ts) and never compresses these files itself.
   */
  const assets = "dist/public/assets";
  let plain = 0;
  let packed = 0;
  // All at once: Node compresses them on several cores.
  const names = (await readdir(assets).catch(() => [] as string[])).filter(compressible);
  await Promise.all(names.map(async (name) => {
    const body = await readFile(`${assets}/${name}`);
    // Not worth a second file, or a second header, under a kilobyte.
    if (body.length < 1024) return;
    const br = await brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } });
    await writeFile(`${assets}/${name}.br`, br);
    plain += body.length;
    packed += br.length;
  }));
  console.log(`brotli copies: ${(plain / 1024).toFixed(0)} kB -> ${(packed / 1024).toFixed(0)} kB`);

  /*
   * The service worker, stamped with this build: a new deploy is a new worker, which drops the old
   * one's cache of the app's files (client/public/sw.js).
   */
  const sw = "dist/public/sw.js";
  const stamp = createHash("sha256").update((await readdir(assets).catch(() => [] as string[])).sort().join()).digest("hex").slice(0, 12);
  await writeFile(sw, (await readFile(sw, "utf-8")).replace("__BUILD__", stamp));

  console.log("building server...");
  const pkg = JSON.parse(await readFile("package.json", "utf-8"));
  const allDeps = [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ];
  const externals = allDeps.filter((dep) => !allowlist.includes(dep));

  await esbuild({
    entryPoints: ["server/index.ts"],
    platform: "node",
    bundle: true,
    format: "cjs",
    outfile: "dist/index.cjs",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    minify: true,
    external: externals,
    logLevel: "info",
  });
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
