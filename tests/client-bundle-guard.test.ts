import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * The browser must not load the database's tables.
 *
 * shared/schema.ts defines every table with drizzle and builds the request
 * schemas from them with drizzle-zod. A single run-time import of it from
 * the client put all of that in the first download, along with every
 * language zod can say an error in: about a quarter of a megabyte for the
 * sake of four small helpers. Types may be imported from it freely, since
 * they are gone before the bundle is built; values may not.
 *
 * This walks the client's imports the way the bundler does, following only
 * the ones that survive compilation, and fails if shared/schema.ts or a
 * drizzle package is reached, or if zod is imported by name (the form that
 * drags its locales in) rather than as a namespace.
 */
const ROOT = path.resolve(__dirname, "..");
const CLIENT = path.join(ROOT, "client", "src");
const SHARED = path.join(ROOT, "shared");

/** The module specifiers a file imports at run time: `import type` and all-`type` named imports are dropped, as the compiler drops them. */
function runtimeImports(src: string): { spec: string; statement: string }[] {
  const out: { spec: string; statement: string }[] = [];
  const re = /(?:^|\n)\s*(import|export)\s+([^;'"]*?)\s*from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[4] || m[5]) {
      out.push({ spec: (m[4] || m[5])!, statement: m[0].trim() });
      continue;
    }
    const clause = m[2].trim();
    if (/^type\b/.test(clause)) continue;
    const named = /^\{([\s\S]*)\}$/.exec(clause);
    if (named) {
      const names = named[1].split(",").map((x) => x.trim()).filter(Boolean);
      if (names.length > 0 && names.every((x) => /^type\s/.test(x))) continue;
    }
    out.push({ spec: m[3], statement: m[0].trim() });
  }
  return out;
}

function resolve(from: string, spec: string): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) base = path.join(CLIENT, spec.slice(2));
  else if (spec.startsWith("@shared/")) base = path.join(SHARED, spec.slice(8));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  if (!base) return null;
  const tries = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  for (let i = 0; i < tries.length; i++) if (fs.existsSync(tries[i]) && fs.statSync(tries[i]).isFile()) return tries[i];
  return null;
}

describe("what the browser downloads", () => {
  const seen = new Map<string, string | null>();
  const packages: { file: string; spec: string; statement: string }[] = [];
  const queue: { file: string; via: string | null }[] = [{ file: path.join(CLIENT, "main.tsx"), via: null }];
  while (queue.length) {
    const { file, via } = queue.pop()!;
    if (seen.has(file)) continue;
    seen.set(file, via);
    const imports = runtimeImports(fs.readFileSync(file, "utf8"));
    for (let i = 0; i < imports.length; i++) {
      const next = resolve(file, imports[i].spec);
      if (next) queue.push({ file: next, via: file });
      else if (!/^[.@]\//.test(imports[i].spec)) packages.push({ file, spec: imports[i].spec, statement: imports[i].statement });
    }
  }
  const rel = (f: string) => path.relative(ROOT, f);
  const chain = (f: string) => {
    const out: string[] = [];
    let at: string | null | undefined = f;
    while (at) {
      out.push(rel(at));
      at = seen.get(at);
    }
    return out.join(" <- ");
  };

  it("walks the client: the entry and the shared helpers are found", () => {
    expect(seen.size).toBeGreaterThan(100);
    expect(seen.has(path.join(SHARED, "metrics.ts"))).toBe(true);
    expect(seen.has(path.join(SHARED, "trade-helpers.ts"))).toBe(true);
  });

  it("never reaches the table definitions", () => {
    const schema = path.join(SHARED, "schema.ts");
    expect(seen.has(schema) ? chain(schema) : "").toBe("");
  });

  it("imports no database package", () => {
    expect(packages.filter((p) => /^drizzle|^postgres$|^pg$/.test(p.spec)).map((p) => `${rel(p.file)}: ${p.spec}`)).toEqual([]);
  });

  it("imports zod as a namespace, so its locales can be left out", () => {
    const byName = packages.filter((p) => p.spec === "zod" && !/import\s+\*\s+as\s+\w+\s+from/.test(p.statement));
    expect(byName.map((p) => `${rel(p.file)}: ${p.statement}`)).toEqual([]);
  });
});
