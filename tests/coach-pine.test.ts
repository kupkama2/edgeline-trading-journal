import { describe, expect, it } from "vitest";
import { pragueDaysAgo } from "../server/call-sheet-pine";
import { CHUNK, chunkLevels, coachPine, pineLabel } from "../server/coach-pine";

/** One coach's own small indicator: what is packed into it, and what may and may not change its hash. */
const NOW = Date.parse("2026-12-10T10:00:00Z");
const call = (levels: Record<string, unknown>[], more: Record<string, unknown> = {}) => ({ date: "2026-12-10", at: "2026-12-10T08:00:00Z", source: "coach-a", items: [{ instrument: "ES", levels }], ...more });
const build = (calls: Record<string, any>[], now = NOW) => coachPine("coach-a", calls, now)!;
const packed = (code: string): string[] => Array.from(code.matchAll(/array\.push\(data, "([^"]*)"\)/g)).flatMap((m) => m[1].split("|"));

describe("a level's label in the script", () => {
  it("cannot leave its string or break the packing", () => {
    expect(pineLabel('a "b" \\ c|d~e\nf\u2028g')).toBe("a 'b' c d e f g");
    expect(pineLabel("x".repeat(80))).toHaveLength(34);
    expect(pineLabel(undefined)).toBe("Level");
    expect(pineLabel("-")).toBe("Level");
    const { code } = build([call([{ label: 'x")\nalert("y|1~2', price: 7300 }])]);
    expect(packed(code)).toEqual(["2~7300~x') alert('y 1 2"]);
  });
  it("keeps every packed string under Pine's limit, whole levels only", () => {
    const levels = Array.from({ length: 300 }, (_, i) => ({ label: `Level number ${i} with a long name`, price: 7000 + i }));
    const { code } = build([call(levels)]);
    const strings = Array.from(code.matchAll(/array\.push\(data, "([^"]*)"\)/g)).map((m) => m[1]);
    expect(strings.length).toBeGreaterThan(1);
    expect(Math.max(...strings.map((s) => s.length))).toBeLessThanOrEqual(CHUNK);
    expect(packed(code)).toHaveLength(300);
    expect(chunkLevels(["a", "b"])).toEqual(["a|b"]);
  });
});

describe("how a level is drawn", () => {
  it("a zone is a box, a level in it or to trade is key, a scalp or unsure one is dashed", () => {
    const { code, levels } = build([call([
      { label: "Box: lows (long)", price: "7,210", priceHigh: 7200 },
      { label: "SFP (in box)", price: 7205 },
      { label: "nVAH", price: 7250, tradable: true },
      { label: "Box: pwVAH", price: 7260 },
      { label: "Open", price: 7270 },
      { label: "Scalp", price: 7280, tradable: true, horizon: "scalp" },
      { label: "About", price: 7290, confidence: "check" },
      { label: "Near", price: 7295, tradable: true, approx: true },
    ])]);
    expect(packed(code)).toEqual(["0~7200~lows (long)~7210", "1~7205~SFP", "1~7250~nVAH", "1~7260~pwVAH", "2~7270~Open", "5~7280~Scalp", "5~7290~About", "4~7295~Near"]);
    expect(levels).toBe(8);
  });
  it("a zone with nothing inside is named by its two edges, not a third time", () => {
    expect(packed(build([call([{ label: "Box: nwVAL", price: 7341, priceHigh: 7347 }])]).code)).toEqual(["1~7341~nwVAL", "0~7341~-~7347", "1~7347~nwVAL"]);
  });
  it("only on the instrument's own chart, micro and full-size as one", () => {
    const { code } = build([{ ...call([]), items: ["MES", "CL", "GOLD", "BTC"].map((instrument) => ({ instrument, levels: [{ label: "a", price: 0.0000123 }] })) }]);
    for (const c of ['fut("ES") or fut("MES")', 'fut("CL") or fut("MCL")', 'sym("XAU") or sym("GOLD")', 'sym("BTC")']) expect(code).toContain(`    if ${c}\n`);
    expect(packed(code)[0]).toBe("2~0.0000123~a");
  });
});

describe("which calls are read, and the hash", () => {
  const es = call([{ label: "VAH", price: 7300 }, { label: "VAL", price: 7200 }]);
  const older = { ...es, date: "2026-12-09", at: "2026-12-09T08:00:00Z", items: [{ instrument: "ES", levels: [{ label: "Old", price: 1 }] }, { instrument: "NQ", levels: [{ label: "Kept", price: 25000 }] }] };
  it("takes each instrument's newest call with levels, this coach's, of the last ten days", () => {
    const empty = { ...es, at: "2026-12-10T09:00:00Z", items: [{ instrument: "ES", levels: [] }] };
    const b = build([older, empty, es, { ...es, source: "coach-b", at: "2026-12-10T09:30:00Z", items: [{ instrument: "SOL", levels: [{ price: 5 }] }] }]);
    expect(packed(b.code)).toEqual(["2~7200~VAL", "2~7300~VAH", "2~25000~Kept"]);
    expect(b.callsUpTo).toBe("2026-12-10");
    expect(coachPine("coach-a", [{ ...es, date: "2026-11-20" }], NOW)).toBeNull();
    expect(coachPine("coach-z", [es], NOW)).toBeNull();
  });
  it("stays the same for another order, build time, tested mark or version, and moves with a price", () => {
    const hash = build([es, older]).hash;
    const levels = es.items[0].levels;
    expect(build([older, { ...es, items: [{ instrument: "ES", levels: [...levels].reverse() }] }]).hash).toBe(hash);
    expect(build([es, older], NOW + 3_600_000).hash).toBe(hash);
    expect(build([{ ...es, version: 9, updatedAt: "2026-12-10T09:59:00Z", items: [{ instrument: "ES", levels: levels.map((l) => ({ ...l, label: `${l.label} · tested 09:58 (held)`, testedAt: "2026-12-10T09:58:00Z" })) }] }, older]).hash).toBe(hash);
    expect(build([{ ...es, items: [{ instrument: "ES", levels: [{ ...levels[0], price: 7300.25 }, levels[1]] }] }, older]).hash).not.toBe(hash);
  });
  it("is under 8 KB with 40 levels", () => {
    expect(build([call(Array.from({ length: 40 }, (_, i) => ({ label: `Previous week value area high ${i}`, price: 7000.25 + i * 10 })))]).bytes).toBeLessThan(8000);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("the token's door", () => {
  it("answers one coach's script, its check and its text, and 404 for a coach it does not know", async () => {
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    const express = (await import("express")).default;
    const { registerCallSheetPush } = await import("../server/call-sheet-api");
    const app = express();
    registerCallSheetPush(app);
    const server = app.listen(0);
    const TOKEN = "a-long-personal-token-for-the-test";
    const before = process.env.CALL_SHEET_TOKEN;
    process.env.CALL_SHEET_TOKEN = TOKEN;
    const id = `${pragueDaysAgo(0)}__coach-pine-a`;
    const get = (q: string, token?: string) => fetch(`http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/indicator?${q}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    try {
      await callSheetStore.set("calls", id, JSON.stringify(call([{ label: "VAH", price: 7300 }], { date: pragueDaysAgo(0), source: "coach-pine-a" })), new Date().toISOString());
      expect((await get("only=coach-pine-a")).status).toBe(401);
      const full = await (await get("only=coach-pine-a", TOKEN)).json();
      expect(full).toMatchObject({ levels: 1, callsUpTo: pragueDaysAgo(0), notes: [], bytes: Buffer.byteLength(full.code) });
      expect(full.code).toContain('indicator("Coach Pine A levels"');
      const { code: _code, ...rest } = full;
      expect(await (await get("only=coach-pine-a&check=1", TOKEN)).json()).toEqual(rest);
      const raw = await get("only=coach-pine-a&raw=1", TOKEN);
      expect(raw.headers.get("x-levels-hash")).toBe(full.hash);
      expect(await raw.text()).toContain("2~7300~VAH");
      for (const q of ["only=nobody", "only=Bad%20Id", "only="]) {
        const r = await get(q, TOKEN);
        expect(r.status).toBe(404);
        expect((await r.json()).message).toMatch(/levels in the last 10 days/);
      }
    } finally {
      if (before == null) delete process.env.CALL_SHEET_TOKEN;
      else process.env.CALL_SHEET_TOKEN = before;
      server.close();
      await callSheetStore.remove("calls", id);
    }
  });
});
