/** The database of one test worker: the named one with the worker's number after it. */
export function workerDatabase(url: string, worker: number | string): string {
  const u = new URL(url);
  u.pathname = `${u.pathname}_w${worker}`;
  return u.toString();
}
