/**
 * The bars held in memory (bar-store.ts), saved every few minutes and put back when the server starts.
 *
 * Every deploy starts a new server with nothing in memory, so the first chart opened after one waited for its
 * whole window to be read from the venue again. With the latest series saved, that chart is drawn at once and
 * only the bars since the save are read behind it.
 */
import { lastWords } from "./last-words";
import { restoreSeries, snapshotSeries, type SavedSeries } from "./bar-store";
import { callSheetStore } from "./stores";

const ID = "series";
const EVERY_MS = 5 * 60_000;
let saving = false;
let lastSaved = "";

async function save(): Promise<void> {
  if (saving) return;
  saving = true;
  try {
    const list = snapshotSeries();
    if (!list.length) return;
    // Nothing read or streamed since the last save: nothing to write.
    const stamp = list.map((s) => `${s.key}@${s.toldAt ?? s.syncedAt}`).join("|");
    if (stamp === lastSaved) return;
    await callSheetStore.set("bars", ID, JSON.stringify({ savedAt: Date.now(), series: list }), new Date().toISOString());
    lastSaved = stamp;
  } catch (err: any) {
    console.warn(`[bars] save failed: ${String(err?.message ?? err).slice(0, 200)}`);
  } finally {
    saving = false;
  }
}

export async function startBarPersistence(): Promise<void> {
  if (process.env.VITEST) return;
  try {
    const doc = await callSheetStore.get("bars", ID);
    const body = doc ? (JSON.parse(doc.body) as { savedAt?: number; series?: SavedSeries[] }) : null;
    const list = body?.series;
    // A save from more than a day ago is not worth starting from.
    const age = Date.now() - Number(body?.savedAt ?? 0);
    if (Array.isArray(list) && age < 24 * 3600_000) console.log(`[bars] restored ${restoreSeries(list)} series`);
  } catch (err: any) {
    console.warn(`[bars] restore failed: ${String(err?.message ?? err).slice(0, 200)}`);
  }
  setInterval(() => void save(), EVERY_MS).unref();
  // Render stops the old server with SIGTERM once the new one is up: one last save on the way out.
  // Not `once`: started through npm it may come twice, and the second would end it before the first is dealt with.
  let going = false;
  process.on("SIGTERM", () => {
    if (going) return;
    going = true;
    void Promise.allSettled([save(), ...lastWords.map((say) => say())]).finally(() => process.exit(0));
    // Render ends it by force 30 s after the signal: a slow order on Propr has until shortly before that to finish.
    setTimeout(() => process.exit(0), 25_000).unref();
  });
}
