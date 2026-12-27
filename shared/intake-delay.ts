/** Delay at publication, never age at the next market tick. A timely limit
 * can wait for days. A delayed signal may already have traded through. */
export const MAX_INTAKE_DELAY = 15 * 60_000;
export const LATE_SIGNAL = "Discord signal delayed 15m or more · review before entry";

export function delayedSignal(row: { [key: string]: unknown }): boolean {
  return typeof row.intakeDelayMs === "number" && row.intakeDelayMs >= MAX_INTAKE_DELAY;
}

/** The PC reader can push finished trades instead of native intake posts.
 * Require an actual Discord permalink or message id, never a guessed date. */
export function pushedTiming(data: Record<string,unknown>, now: number) {
  const match = typeof data.postId === "string" ? /^discord__(\d{15,22})$/.exec(data.postId)
    : typeof data.link === "string" ? /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/\d+\/\d+\/(\d{15,22})\/?(?:[?#].*)?$/.exec(data.link) : null;
  if (!match) return {};
  const posted = Number(BigInt(match[1]) >> 22n) + 1420070400000;
  if (posted>now) return {};
  return {intakeDelayMs:now-posted};
}
