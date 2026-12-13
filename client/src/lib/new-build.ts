/**
 * A deploy while a tab is open.
 *
 * The built scripts are named by their hash, and a deploy replaces them all. A tab opened before it still has the
 * old page, which names the old files, so the first part of the app it loads late (a page not opened yet) asks for
 * a file that is gone, and the page says "Failed to fetch dynamically imported module". The cure is the new page:
 * the tab reloads itself, once. A second failure within a minute is not a deploy (the network is down, or the file
 * really is broken) and is left to the error card, so a reload can never loop.
 */
const KEY = "edgeline.reloadedForBuild";
const WINDOW_MS = 60_000;

/** Whether an error is a script of the app that could not be loaded. */
export function isStaleChunk(err: unknown): boolean {
  const text = String((err as any)?.message ?? err ?? "");
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed/i.test(text);
}

/** Reloads the page for the new build, unless it already did so in the last minute. True when it reloads. */
export function reloadForNewBuild(now = Date.now(), store: Pick<Storage, "getItem" | "setItem"> | null = safeSession(), reload = () => window.location.reload()): boolean {
  try {
    const last = Number(store?.getItem(KEY) ?? 0);
    if (now - last < WINDOW_MS) return false;
    store?.setItem(KEY, String(now));
  } catch {
    /* no storage: one reload is still better than a dead page */
  }
  reload();
  return true;
}

function safeSession(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}
