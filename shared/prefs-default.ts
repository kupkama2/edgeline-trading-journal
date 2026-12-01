/**
 * The preferences an account has before it sets any. Apart from the schema
 * for the same reason as shared/trade-helpers.ts: the client needs the
 * values, not the tables.
 */
import { DEFAULT_GATE } from "./gate";
import { DEFAULT_GUARDRAILS } from "./guardrails";
import type { UserPrefs } from "./schema";

export const DEFAULT_PREFS: UserPrefs = { reviewMode: "remind", reviewEnforcedSince: null, guard: DEFAULT_GUARDRAILS, gate: DEFAULT_GATE };
