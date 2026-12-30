import type { UseQueryResult } from "@tanstack/react-query";

type Read = Pick<UseQueryResult, "data" | "dataUpdatedAt" | "isPaused" | "isError" | "isFetching" | "refetch">;

/** Missing and stale reads must not look like a confirmed empty order book. */
export function ReadStatus({ label, query }: { label: string; query: Read }) {
  const { data, dataUpdatedAt, isPaused, isError, isFetching, refetch } = query;
  const failed = isError || isPaused;
  if (!failed && data != null) return null;
  const last = data != null && dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString(undefined, { hourCycle: "h23" }) : null;
  return (
    <div role="status" className={`flex flex-wrap items-center gap-x-2 px-3 py-2 text-xs ${failed ? "bg-amber-500/5 text-amber-500" : "text-muted-foreground"}`}>
      <span>{label} · {isPaused ? "offline" : isError ? "unavailable" : "loading…"}{last && ` · last read ${last}`}</span>
      {isError && !isPaused && (
        <button type="button" className="font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
          disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? "Retrying…" : "Retry"}
        </button>
      )}
    </div>
  );
}
