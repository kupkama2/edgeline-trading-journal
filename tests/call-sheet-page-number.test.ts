import { QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidateCallSheet } from "../client/src/lib/call-sheet";
import { queryClient } from "../client/src/lib/queryClient";

const DB = !!process.env.DATABASE_URL;

/*
 * An open tab is told the sheet's number with every write and reads the whole sheet again (hundreds of kilobytes)
 * unless it holds that number; what it is sent is the whole sheet unless the tag it holds still fits. The intake's
 * heartbeat (meta/intake) is rewritten every few minutes, and it moved both: the next write of anything, a note for
 * the brain included, had every tab download the sheet again with nothing on it changed.
 */
describe.skipIf(!DB)("the sheet's number and tag stand still for what is not on the page", () => {
  it("a heartbeat, a note for the brain, a task's working document and a post leave a tab as it is", async () => {
    const { initSchema, callSheetGen, callSheetStore } = await import("../server/storage");
    const { applyCallWrites, registerCallSheetRoutes } = await import("../server/call-sheet-api");
    const { changeIntakeMeta, ingestPost } = await import("../server/call-sheet-intake");
    const { withTabBeat } = await import("../shared/call-sheet-intake");
    await initSchema();
    await callSheetStore.clear();
    const app = (await import("express")).default();
    app.use((await import("express")).default.json());
    app.use((req: any, _res, next) => {
      req.account = { isOwner: true };
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet`;
    const read = (tag = "") => fetch(base, { headers: { "If-None-Match": tag } });
    const beat = (channelId: string, at: string) => changeIntakeMeta((m) => withTabBeat(m, { source: "userscript", channelId, channelName: "a channel" }, new Date(at)), new Date(at));
    try {
      await applyCallWrites([{ op: "set", collection: "trades", id: "t1", data: { instrument: "BTC", stop: 1 } }]);
      await beat("c1", "2026-03-10T12:00:00.000Z");
      // What a tab holds: the sheet, its tag and its number.
      const first = await read();
      const tag = first.headers.get("etag")!;
      const held = (await first.json()) as { gen: number; meta: Record<string, any> };
      expect(held.gen).toBe(callSheetGen.page);
      // A tab opened before this change reads the heartbeat from the sheet: it is still in the answer.
      expect(held.meta.intake.tabs.c1.seenAt).toBe("2026-03-10T12:00:00.000Z");
      /** Whether a tab holding `held` would read the sheet again when told of a change, and what it would be sent if it did. */
      const tab = async () => ({ asks: callSheetGen.page > held.gen, status: (await read(tag)).status });
      const still = { asks: false, status: 304 };

      const docsBefore = callSheetGen.docs;
      await beat("c1", "2026-03-10T12:05:00.000Z");
      await beat("c2", "2026-03-10T12:05:01.000Z");
      expect(await tab(), "a reader's tab said it is open").toEqual(still);
      await ingestPost({ source: "userscript", channelId: "c1", messageId: "m1", author: "zz-alba", postedAt: "2026-03-10T12:06:00.000Z", text: "a post", links: [], imageUrls: [] }, new Date("2026-03-10T12:06:01.000Z"));
      expect(await tab(), "a post was stored").toEqual(still);
      await applyCallWrites([{ op: "set", collection: "brain", id: "kb~note", data: { title: "A note", text: "words" } }]);
      expect(await tab(), "a note for the brain").toEqual(still);
      await applyCallWrites([{ op: "set", collection: "postEdits", id: "p1", data: { edits: [] } }]);
      expect(await tab(), "an edit kept for the audit").toEqual(still);
      for (const id of ["pinegen", "tools", "rsWatchlist", "coachCards", "pilot", "propr", "gapsDone"]) {
        await applyCallWrites([{ op: "set", collection: "meta", id, data: { at: id } }], undefined, true);
        expect(await tab(), `meta/${id}`).toEqual(still);
      }
      // The number everything else built once per change goes by (the indicator reads meta/pinegen) moved with each.
      expect(callSheetGen.docs).toBeGreaterThan(docsBefore + 8);

      // The page reads the heartbeat on its own, as it is now.
      const own = (await (await fetch(`${base}/intake-meta`)).json()) as { intake: Record<string, any> };
      expect(own.intake.tabs.c1.seenAt).toBe("2026-03-10T12:05:00.000Z");
      expect(own.intake.tabs.c2.seenAt).toBe("2026-03-10T12:05:01.000Z");
      expect(own.intake.channels.c1.lastAt).toBe("2026-03-10T12:06:00.000Z");

      // Everything that is on the page still moves both, each in turn.
      let at = held.gen;
      let last = tag;
      const moves = async (what: string, write: any) => {
        await applyCallWrites([write]);
        expect(callSheetGen.page, `${what}: the number`).toBeGreaterThan(at);
        at = callSheetGen.page;
        const r = await read(last);
        expect(r.status, `${what}: the answer`).toBe(200);
        last = r.headers.get("etag")!;
        const body = (await r.json()) as { gen: number; meta: Record<string, any>; copy: Record<string, any> };
        expect(body.gen).toBe(at);
        return body;
      };
      for (const collection of ["calls", "days", "trades", "videos"]) {
        await moves(`${collection} written`, { op: "set", collection, id: "2026-03-10__one", data: { note: "a" } });
        await moves(`${collection} deleted`, { op: "delete", collection, id: "2026-03-10__one" });
      }
      for (const id of ["feed", "coachPrefs", "sources", "channels", "dismissed", "untracked"]) await moves(`meta/${id}`, { op: "set", collection: "meta", id, data: { at: id } });
      expect((await moves("the copy ran", { op: "set", collection: "meta", id: "artifactSync", data: { lastRunAt: "2026-03-10T13:00:00.000Z" } })).copy.lastRunAt).toBe("2026-03-10T13:00:00.000Z");
      // A sheet sent whole carries the heartbeat as it is then.
      expect((await moves("a stop moved", { op: "update", collection: "trades", id: "t1", data: { stop: 2 } })).meta.intake.tabs.c2.seenAt).toBe("2026-03-10T12:05:01.000Z");

      // The page's own save is answered with the number the tab then holds, so its own word is not read again.
      const put = await fetch(`${base}/docs/meta/dismissed`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: { keys: ["k"] } }) });
      expect(((await put.json()) as { gen: number }).gen).toBe(callSheetGen.page);
      expect(callSheetGen.page).toBeGreaterThan(at);

      // Emptied, or found written by another server: every tab reads again.
      at = callSheetGen.page;
      callSheetStore.reread("docs");
      expect(callSheetGen.page).toBeGreaterThan(at);
      at = callSheetGen.page;
      await callSheetStore.clear();
      expect(callSheetGen.page).toBeGreaterThan(at);
      expect((await read(last)).status).toBe(200);
      expect(await (await fetch(`${base}/intake-meta`)).json()).toEqual({ intake: null });
    } finally {
      await callSheetStore.clear();
      await new Promise((r) => server.close(r));
    }
  }, 60_000);
});

describe("the page's own reading of the heartbeat", () => {
  const settle = () => new Promise((r) => setTimeout(r, 10));
  let stop = () => {};
  afterEach(() => {
    stop();
    queryClient.clear();
  });
  it("is read again at every word, also one that leaves the sheet alone", async () => {
    const sheet = vi.fn(async () => ({ gen: 7 }));
    const intake = vi.fn(async () => ({ intake: {} }));
    const a = new QueryObserver(queryClient, { queryKey: ["/api/call-sheet"], queryFn: sheet }).subscribe(() => {});
    const b = new QueryObserver(queryClient, { queryKey: ["/api/call-sheet/intake-meta"], queryFn: intake }).subscribe(() => {});
    stop = () => (a(), b());
    await settle();
    // The tab holds number 7 by now (useCallSheet notes it; here the word itself does, once the read is in).
    invalidateCallSheet(false, 7);
    await settle();
    const [sheetReads, intakeReads] = [sheet.mock.calls.length, intake.mock.calls.length];
    // A write that is not on the page: the same number again. A price run: no number.
    invalidateCallSheet(false, 7);
    await settle();
    invalidateCallSheet(true);
    await settle();
    expect(sheet).toHaveBeenCalledTimes(sheetReads);
    expect(intake).toHaveBeenCalledTimes(intakeReads + 2);
  });
});
