import { callGaps, type CallGap } from "@shared/call-gaps";
import type { CallDoc, CoachTrade } from "@shared/call-sheet-view";
import type { StreamSchedule } from "@shared/call-sheet-intake";
import type { VideoDoc } from "@shared/call-sheet-stats";
import { callSheetStore } from "./storage";

const docs = async <T>(collection: "calls" | "trades" | "videos"): Promise<T[]> =>
  (await callSheetStore.list(collection)).map((d) => ({ ...JSON.parse(d.body), id: d.id }));
const meta = async <T>(id: string): Promise<T | null> => {
  const d = await callSheetStore.get("meta", id);
  return d ? JSON.parse(d.body) : null;
};

/** What is left undone now, without what meta/gapsDone settles. */
export async function readCallGaps(now = Date.now()): Promise<CallGap[]> {
  const [calls, trades, videos, schedule, settled] = await Promise.all([
    docs<CallDoc>("calls"),
    docs<CoachTrade>("trades"),
    docs<VideoDoc>("videos"),
    meta<StreamSchedule>("streamSchedule"),
    meta<Record<string, unknown>>("gapsDone"),
  ]);
  return callGaps({ calls, trades, videos, schedule, settled: settled ?? {}, now });
}
