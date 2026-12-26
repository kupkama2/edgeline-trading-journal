/**
 * Whether a trade's page shows its placeholder instead of the trade.
 *
 * A trade that is in hand stays on the screen while the journal's list is read again. The list is "loading" again
 * every time it is retried after a failure, and the trade's page mounts readers of that list: taking the trade off
 * the screen for each retry made every retry start the next one, about fifty requests a second for as long as the
 * list would not load.
 */
export function waitingForTrade(v: { hasTrade: boolean; listLoading: boolean; listed: boolean; singleLoading: boolean }): boolean {
  if (v.hasTrade) return false;
  return v.listLoading || (!v.listed && v.singleLoading);
}
