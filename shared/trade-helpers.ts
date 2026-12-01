/**
 * What the browser needs of a trade's rules at run time, apart from the
 * tables: the JSON columns read back, the exit-reason lists, and the one
 * rule about which trades owe a stop.
 *
 * It is its own file so the client can import it without shared/schema.ts,
 * which brings the database's table definitions with it. Everything here is
 * exported from the schema as well, so the server reads it from where it
 * always did.
 *
 * The zod import is the namespace form on purpose: named that way a bundler
 * can leave out the parts of the library nothing calls, its translated
 * error messages above all.
 */
import * as z from "zod";

/* ------------------------------- playbook ------------------------------ */

/**
 * Optional "edge checklist" captured when logging a trade. Stored as a JSON
 * text column (same convention as rationaleTags, since SQLite has no object
 * type). Every field is optional — logging a trade fast must stay possible.
 */
export const playbookSchema = z.object({
  setupName: z.string().optional(),
  stopLogic: z.string().optional(),
  targetLogic: z.string().optional(),
  confidence: z.number().int().min(1).max(5).optional(),
  standAside: z.string().optional(),
});

export type TradePlaybook = z.infer<typeof playbookSchema>;

export function parsePlaybook(json: string | null | undefined): TradePlaybook | null {
  if (!json) return null;
  try {
    const parsed = playbookSchema.safeParse(JSON.parse(json));
    if (!parsed.success) return null;
    const p = parsed.data;
    const hasAny = Object.values(p).some(
      (v) => v != null && String(v).trim() !== "",
    );
    return hasAny ? p : null;
  } catch {
    return null;
  }
}

/**
 * Read the extra-TP column back into numbers, defensively: the column is free
 * text, so anything that isn't a positive finite number is dropped rather than
 * allowed to poison a price display. Order is preserved — TP2 comes back
 * before TP3 because that is the order they were planned in.
 */
export function parseExtraTargets(json: string | null | undefined): number[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is number => typeof x === "number" && isFinite(x) && x > 0);
  } catch {
    return [];
  }
}

/**
 * How the position ended — the FACT, never the judgement.
 *
 * The old list mixed the two: 'manual_early' and 'manual_late' recorded both
 * that you closed by hand and that you thought it was mistimed, which meant
 * the one question worth answering — "when I ignore my target, am I ahead?" —
 * could never be asked without also trusting your mood at the time. The verdict
 * now lives on exitGrade (self-reported) and in managementDeltaR (arithmetic),
 * and this column only says what happened.
 *
 * The two legacy values stay accepted so old exports and CSV imports still
 * load; storage migrates them to 'discretion' plus the matching exit grade.
 */
export const exitReasonEnum = z.enum([
  "target",
  "stop",
  "trailed",
  "breakeven",
  /** Closed by hand while the plan was still valid — a decision, not a trigger. */
  "discretion",
  /** The reason to be in it disappeared, so the level stopped mattering. */
  "invalidated",
  /** Session over, had to leave — the market never resolved it. */
  "time",
  "other",
  "manual_early",
  "manual_late",
]);

export const noManagementOutcomeEnum = z.enum([
  "target_first",
  "stop_first",
  "undetermined",
]);

/**
 * Which statuses owe a stop and a target.
 *
 * Exported because this rule is checked in two places — here on the way in,
 * and again on the server against the MERGED row, since a PATCH carries only
 * what changed and a trade can be walked into a live state one field at a
 * time. Two copies of it drifted apart exactly once and it cost the ability
 * to cancel a resting order: the copy on the route excluded only "pending",
 * so cancelling an order that never had a stop — which is what most resting
 * orders look like — was rejected as a live trade missing its risk.
 *
 * A pending order is a plan, and a cancelled one never became a position.
 * Neither has an R to poison.
 */
export const needsRisk = (status: string | null | undefined) =>
  (status ?? "open") !== "pending" && status !== "cancelled";

/** The fields a live trade cannot go without, and which of them are absent. */
export const missingRisk = (v: {
  status?: string | null;
  initialStop?: number | null;
  initialTarget?: number | null;
  /** A tilt trade owes nothing: it is logged to be counted, not measured. */
  tilt?: boolean | null;
  /** Nor does a scalp: its risk is a figure, not a level. */
  scalp?: boolean | null;
}) =>
  /*
   * The stop is what is owed. A target with no value is filled in as 1R on
   * the way into the database (shared/default-target.ts), so only a trade
   * with neither is missing its target — there is nothing to mirror.
   */
  needsRisk(v.status) && !v.tilt && !v.scalp && v.initialStop == null
    ? (["initialStop", "initialTarget"] as const).filter((f) => v[f] == null)
    : [];
