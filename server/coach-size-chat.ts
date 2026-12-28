/**
 * How each coach does and what his trades risk, for the chat: his record on the paper pilot, his size there, which it
 * may set, and his sizes on Propr and Hyperliquid, which go live only by the owner's press (propr_act).
 */
import { COACH_RISK_MAX, COACH_RISK_MIN, coachRisk, tally, type PilotDoc } from "@shared/pilot";
import { PROPR_LIMITS, coachShare } from "@shared/propr";
import type { ProprLive } from "@shared/propr-live";
import { HL_COACHES, type HlCoachDoc } from "@shared/coach-hl";
import { applyCallWrites } from "./call-sheet-api";
import { callSheetStore } from "./storage";

const meta = async <T>(id: string): Promise<T | null> => {
  const row = await callSheetStore.get("meta", id);
  return row ? (JSON.parse(row.body) as T) : null;
};
const cents = (x: number) => Math.round(x * 100) / 100;

/** Each coach the Call Sheet knows or the paper pilot has traded: his id, and the name he goes by. */
export async function coachesKnown(): Promise<Map<string, string>> {
  const [sources, pilot] = await Promise.all([meta<{ sources?: Record<string, { name?: string } | null> }>("sources"), meta<PilotDoc>("pilot")]);
  const out = new Map((pilot?.positions ?? []).map((p) => [p.source, p.source]));
  for (const [id, s] of Object.entries(sources?.sources ?? {})) out.set(id, s?.name ?? id);
  return out;
}

/** Every coach, or the one named, by id or name; with `paper`, his paper size is set first. */
export async function coachSizes(input: { coach?: string; paper?: number }): Promise<unknown> {
  const [names, pilot, live, hl] = await Promise.all([coachesKnown(), meta<PilotDoc>("pilot"), meta<ProprLive>("proprLive"), meta<HlCoachDoc>("hlCoach")]);
  const positions = pilot?.positions ?? [];
  const name = (id: string) => names.get(id) ?? id;
  let ids = Array.from(names.keys()).sort();
  if (input.coach) {
    const want = input.coach.trim().toLowerCase();
    const exact = ids.filter((id) => id.toLowerCase() === want || name(id).toLowerCase() === want);
    const near = exact.length ? exact : ids.filter((id) => `${id} ${name(id)}`.toLowerCase().includes(want));
    if (near.length !== 1) return { error: near.length ? `More than one coach fits: ${near.map((id) => `${name(id)} (${id})`).join(", ")}.` : `No coach called ${input.coach}.` };
    ids = near;
  }
  if (input.paper != null) {
    if (!input.coach) return { error: "Name the coach whose paper size to set." };
    if (!(input.paper >= COACH_RISK_MIN && input.paper <= COACH_RISK_MAX)) return { error: `The paper size can be $${COACH_RISK_MIN} to $${COACH_RISK_MAX}.` };
    await applyCallWrites([{ op: "update", collection: "meta", id: "pilotRisk", data: { [ids[0]]: input.paper } }]);
  }
  const sizes = await meta<Record<string, unknown>>("pilotRisk");
  const usual = (live?.size ?? 0) * PROPR_LIMITS.risk;
  return {
    ...(input.paper != null ? { saved: true } : {}),
    coaches: ids.map((id) => {
      const s = tally(positions.filter((p) => p.source === id));
      return {
        id,
        name: name(id),
        paperRiskDollars: coachRisk(sizes, id),
        proprRiskDollars: usual > 0 ? cents(usual * coachShare(live!.coach, id, live!.size)) : null,
        hyperliquidRiskDollars: { ...HL_COACHES, ...hl?.risk }[id] ?? null,
        paperRecord: { finished: s.n, won: s.wins, r: cents(s.r), dollars: cents(s.pnl), open: s.open, waiting: s.waiting },
      };
    }),
  };
}
