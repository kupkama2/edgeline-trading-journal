import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import compression from "compression";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { brotliCompressSync, brotliDecompressSync, gunzipSync } from "node:zlib";
import { acceptsBrotli, compressible, precompressed } from "../server/precompressed";

/**
 * The built files handed out already compressed.
 *
 * A build directory is made by hand, with a brotli copy beside one script,
 * and served the way the server serves it: the gzip layer, this, then the
 * static files. What is checked is who gets the copy, that it is the same
 * bytes once unpacked, and that everyone else gets what they always got.
 */
const SCRIPT = `console.log(${JSON.stringify("edgeline ".repeat(600))});`;
let dir = "";
let app: Server;
let base = "";

const get = (p: string, accept?: string) =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    // Raw, so nothing unpacks the body or adds an Accept-Encoding of its own.
    const req = require("node:http").get(`${base}${p}`, { headers: accept == null ? {} : { "accept-encoding": accept } }, (res: any) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
  });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "edgeline-dist-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js"), SCRIPT);
  fs.writeFileSync(path.join(dir, "assets", "index-abc123.js.br"), brotliCompressSync(Buffer.from(SCRIPT)));
  // A file with no copy, and a copy whose file is gone: neither is handed out as brotli.
  fs.writeFileSync(path.join(dir, "assets", "plain-def456.css"), "body{color:red}".repeat(200));
  fs.writeFileSync(path.join(dir, "assets", "orphan-000.js.br"), brotliCompressSync(Buffer.from("x")));
  fs.writeFileSync(path.join(dir, "secret.txt"), "not an asset");
  const server = express();
  server.use(compression({ threshold: 1024 }));
  server.use(precompressed(dir));
  server.use(
    express.static(dir, {
      index: false,
      setHeaders(res, file) {
        if (/[\\/]assets[\\/]/.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );
  app = createServer(server);
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => app.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the built files, already compressed", () => {
  it("hands the brotli copy to a browser that takes brotli, as a script, kept for a year", async () => {
    const r = await get("/assets/index-abc123.js", "gzip, deflate, br");
    expect(r.status).toBe(200);
    expect(r.headers["content-encoding"]).toBe("br");
    expect(String(r.headers["content-type"])).toContain("text/javascript");
    expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(String(r.headers.vary)).toContain("Accept-Encoding");
    expect(brotliDecompressSync(r.body).toString()).toBe(SCRIPT);
    expect(r.body.length).toBeLessThan(SCRIPT.length);
  });

  it("gives everyone else what they always got: gzip from the layer above, or the file as it is", async () => {
    const gz = await get("/assets/index-abc123.js", "gzip");
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gz.body).toString()).toBe(SCRIPT);
    expect(gz.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    // A cache must know the answer depends on what was asked for.
    expect(String(gz.headers.vary)).toContain("Accept-Encoding");

    const bare = await get("/assets/index-abc123.js");
    expect(bare.headers["content-encoding"]).toBeUndefined();
    expect(bare.body.toString()).toBe(SCRIPT);

    const refused = await get("/assets/index-abc123.js", "br;q=0, gzip");
    expect(refused.headers["content-encoding"]).toBe("gzip");
  });

  it("only for files the build made a copy of, by name, and nothing outside assets", async () => {
    // No copy on disk: it goes through as before (the layer above may compress it itself), and reads the same.
    const css = await get("/assets/plain-def456.css", "br");
    expect(css.status).toBe(200);
    const text = css.headers["content-encoding"] === "br" ? brotliDecompressSync(css.body).toString() : css.body.toString();
    expect(text).toBe("body{color:red}".repeat(200));

    // A copy with no file beside it is not a thing to serve as that file.
    expect((await get("/assets/orphan-000.js", "br")).status).toBe(404);
    // No path a visitor types is joined onto the disk by this.
    for (const p of ["/assets/../secret.txt", "/assets/%2e%2e/secret.txt", "/assets/index-abc123.js/../../secret.txt"]) {
      const r = await get(p, "br");
      expect(r.headers["content-encoding"]).toBeUndefined();
    }
  });

  it("answers a HEAD with the same headers and no body", async () => {
    const r = await new Promise<{ headers: any; len: number }>((resolve, reject) => {
      const req = require("node:http").request(`${base}/assets/index-abc123.js`, { method: "HEAD", headers: { "accept-encoding": "br" } }, (res: any) => {
        let len = 0;
        res.on("data", (c: Buffer) => (len += c.length));
        res.on("end", () => resolve({ headers: res.headers, len }));
      });
      req.on("error", reject);
      req.end();
    });
    expect(r.headers["content-encoding"]).toBe("br");
    expect(r.len).toBe(0);
  });
});

describe("what takes brotli, and what is worth a copy", () => {
  it("reads Accept-Encoding the way a browser writes it", () => {
    expect(acceptsBrotli("gzip, deflate, br, zstd")).toBe(true);
    expect(acceptsBrotli("br")).toBe(true);
    expect(acceptsBrotli("BR;q=0.5")).toBe(true);
    expect(acceptsBrotli("gzip, br;q=0")).toBe(false);
    expect(acceptsBrotli("gzip, deflate")).toBe(false);
    expect(acceptsBrotli("brotli")).toBe(false);
    expect(acceptsBrotli(undefined)).toBe(false);
    expect(acceptsBrotli(["gzip", "br"])).toBe(true);
  });

  it("copies text and leaves what is compressed already", () => {
    expect(["a.js", "a.css", "a.svg", "a.JSON"].every(compressible)).toBe(true);
    expect(["a.png", "a.woff2", "a.jpg", "a.js.br"].some(compressible)).toBe(false);
  });
});
