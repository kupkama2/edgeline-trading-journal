import { parseOrderStory, stepText, type ClosedHow } from "@shared/order-story";

const OUT: Record<ClosedHow, string> = { stop: "stop", target: "TP", limit: "limit", market: "market", liquidation: "liquidated", unknown: "" };
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", hourCycle: "h23", minute: "2-digit" });

/**
 * How the venue says a trade was managed: one line per order event, oldest
 * first, then what took it out. The prices are on the chart; this is the
 * order they happened in.
 */
export function OrderStoryList({ raw }: { raw: string | null | undefined }) {
  const story = parseOrderStory(raw);
  if (!story || (!story.steps.length && !story.closedBy)) return null;
  return (
    <ul className="space-y-0.5 font-mono text-[12px]" data-testid="order-story">
      {story.ladder && (
        // The ladder in two numbers: rungs filled of placed, size got of planned.
        <li className="mb-1 text-muted-foreground" data-testid="order-story-ladder">
          Ladder {story.ladder.filled}/{story.ladder.rungs} · {+story.ladder.got.toFixed(6)}/{+story.ladder.planned.toFixed(6)}
        </li>
      )}
      {story.steps.map((s, i) => (
        <li key={i} className={`flex gap-3 border-l-2 pl-2 ${s.what === "filled" ? "border-foreground/60" : "border-border"}`}>
          {/* A move made by modifying the order is dated by when the venue next listed it: "≤" that time. */}
          <span className="w-28 shrink-0 text-muted-foreground">{s.by ? "≤ " : ""}{when(s.at)}</span>
          <span className={s.what === "filled" ? "font-semibold" : s.what === "cancelled" ? "text-muted-foreground line-through" : ""}>{stepText(s)}</span>
        </li>
      ))}
      {story.closedBy && (
        <li className="flex gap-3 border-l-2 border-foreground pl-2" data-testid="order-story-out">
          <span className="w-28 shrink-0 text-muted-foreground">{when(story.closedBy.at)}</span>
          <span className="font-semibold">
            Out {story.closedBy.px}
            {OUT[story.closedBy.how] ? ` · ${OUT[story.closedBy.how]}` : ""}
          </span>
        </li>
      )}
    </ul>
  );
}
