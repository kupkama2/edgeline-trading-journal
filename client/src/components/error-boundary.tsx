import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { said } from "@/lib/format";
import { isStaleChunk, reloadForNewBuild } from "@/lib/new-build";

/**
 * Where a part of the page that threw stops, instead of taking the rest
 * down with it.
 *
 * Without one, a single card reading a field that was not there blanked the
 * whole app, header and all, and the only way back was a reload that hit
 * the same card again. With one around the pages the header and the tabs
 * stay, and with one inside the trade's window a broken trade can still be
 * closed. `resetKey` clears it when it changes: going to another page is a
 * fresh start.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string; what?: string; note?: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // A part of an older build that a deploy took away: the new page is the cure, and the card shows only if that fails.
    if (isStaleChunk(error) && reloadForNewBuild()) return;
    console.error("[edgeline] a part of the page failed", error, info.componentStack);
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm" role="alert" data-testid="error-boundary">
        <p className="flex items-center gap-2 font-semibold text-amber-500">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {this.props.what ?? "This page"} could not be drawn.
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{this.props.note ?? "Nothing was lost: what you logged is saved. The rest of the journal still works."}</p>
        <p className="mt-2 break-words font-mono text-[12px] text-muted-foreground">{String(error.message || error).slice(0, 240)}</p>
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="outline" className="h-8" onClick={() => this.setState({ error: null })} data-testid="button-error-retry">
            Try again
          </Button>
          <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" onClick={() => window.location.reload()} data-testid="button-error-reload">
            Reload the page
          </Button>
        </div>
      </div>
    );
  }
}

/** A read that failed, said so, with a way to ask again: a failed load must not look like an empty journal. */
export function QueryError({ what, error, onRetry, testId = "query-error" }: { what: string; error: unknown; onRetry: () => void; testId?: string }) {
  const text = said(error).slice(0, 160);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs" role="alert" data-testid={testId}>
      <span className="flex min-w-0 items-center gap-1.5 text-amber-500">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0">
          {what} could not be loaded{text ? `: ${text}` : "."}
        </span>
      </span>
      <Button size="sm" variant="outline" className="h-8" onClick={onRetry} data-testid={`${testId}-retry`}>
        Try again
      </Button>
    </div>
  );
}
