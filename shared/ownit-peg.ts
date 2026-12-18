/**
 * A following (pegged) order that also went to Ownit. The server re-prices the Hyperliquid order as its level moves;
 * Ownit has no API, so the open Terminal page passes each move on through the add-on. This says what to pass on.
 */
import type { OwnitSend } from "./ownit-sends";

export type PegStep =
  | { kind: "drop"; why: string }
  /** `exitsFirst`: the entry moves toward the stop, so the stop goes first and is never on the wrong side. */
  | { kind: "move"; from: number; to: number; stop: number | null; target: number | null; exitsFirst: boolean };

const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

export function pegStep(s: Pick<OwnitSend, "long" | "entry" | "stop" | "target" | "pegFailed">, rule: { status: string; note?: string | null; state?: { entry?: number | null; stop?: number | null; target?: number | null } } | undefined): PegStep | null {
  if (!rule) return { kind: "drop", why: "its rule is gone" };
  if (rule.status !== "live") return { kind: "drop", why: rule.note || "it stopped following" };
  const to = rule.state?.entry;
  if (to == null || !(to > 0) || same(to, s.entry)) return null;
  // Ownit refused this very move: not asked again until the level moves on.
  if (s.pegFailed != null && same(to, s.pegFailed)) return null;
  const by = to - s.entry;
  const shifted = (x: number | null | undefined) => (x != null ? Number((x + by).toPrecision(8)) : null);
  return { kind: "move", from: s.entry, to, stop: rule.state?.stop ?? shifted(s.stop), target: rule.state?.target ?? shifted(s.target), exitsFirst: s.long ? by < 0 : by > 0 };
}
