import { beforeEach, describe, expect, it, vi } from "vitest";

/** While true, the database answers every question with no rows, as the driver can when its connections drop: nothing was run. */
const cut = vi.hoisted(() => ({ on: false }));
vi.mock("../server/db", async (original) => {
  const real = await original<typeof import("../server/db")>();
  const sql = new Proxy(real.sql, { apply: (target, self, args) => (cut.on ? Promise.resolve([]) : Reflect.apply(target as any, self, args)) });
  return { ...real, sql };
});

describe.skipIf(!process.env.DATABASE_URL)("the record of real orders, when the database's connections drop", () => {
  beforeEach(async () => {
    cut.on = false;
    const { initSchema } = await import("../server/storage");
    await initSchema();
    const { sql } = await import("../server/db");
    await sql`DELETE FROM call_sheet_docs WHERE collection = 'meta' AND id = 'proprLive'`;
  });

  it("is not taken for missing when an answer has no rows, and is when there is none", async () => {
    const { readLive } = await import("../server/propr-live");
    const { callSheetStore } = await import("../server/storage");
    expect(await readLive(true)).toBeNull();
    await callSheetStore.set("meta", "proprLive", JSON.stringify({ trades: [{ id: "t1" }], decisions: [] }), "now");
    cut.on = true;
    await expect(readLive(true)).rejects.toThrow("could not be read");
    // Only the first answer was lost: the record is there after all, and is still not started over.
    const get = vi.spyOn(callSheetStore, "get").mockResolvedValueOnce(null);
    cut.on = false;
    await expect(readLive(true)).rejects.toThrow("could not be read");
    get.mockRestore();
    expect((await readLive(true))?.trades).toEqual([{ id: "t1" }]);
  });

  it("is not taken for saved when it was not", async () => {
    const { callSheetStore } = await import("../server/storage");
    cut.on = true;
    await expect(callSheetStore.set("meta", "proprLive", "{}", "now")).rejects.toThrow("was not saved");
    cut.on = false;
    expect(await callSheetStore.get("meta", "proprLive", true)).toBeNull();
    expect(await callSheetStore.set("meta", "proprLive", "{}", "now")).toBe(1);
    expect(await callSheetStore.set("meta", "proprLive", "{}", "now")).toBe(2);
  });

  it("nor is the saved key taken for none until the next start", async () => {
    vi.resetModules();
    process.env.PROPR_API_KEY = "pk_test";
    const { proprKey, saveProprKey } = await import("../server/propr-api");
    cut.on = true;
    await expect(proprKey()).rejects.toThrow("could not be read");
    cut.on = false;
    expect(await proprKey()).toBe("pk_test");
    // A new one that never reached the database is not used as if it had: the next start would not have it.
    cut.on = true;
    await expect(saveProprKey("pk_other")).rejects.toThrow("was not saved");
    cut.on = false;
    expect(await proprKey()).toBe("pk_test");
    delete process.env.PROPR_API_KEY;
  });
});
