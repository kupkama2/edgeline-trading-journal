/**
 * What parts of the server have to say or to finish before it goes: each is run when Render stops it with SIGTERM,
 * beside the last save of the bars (server/bar-persist.ts), and the server ends when all are done, or after 25 seconds.
 */
export const lastWords: (() => Promise<unknown>)[] = [];

/** How long a server on its way out waits for an order it is sending, or whatever else is under way (ms). */
const FINISH_MS = 20_000;
/** Wait for work under way to end, well or badly; false when it has not by then. */
export async function finished(work: Iterable<Promise<unknown>>, ms = FINISH_MS): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((r) => (timer = setTimeout(r, ms, false)));
  try {
    return await Promise.race([Promise.allSettled(Array.from(work)).then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}
