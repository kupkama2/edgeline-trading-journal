/**
 * "Refresh now" on the Call Sheet: start the copy task on demand.
 *
 * The coach scans write to the old Call Sheet page; a Claude Code scheduled
 * task copies what is new from there into Edgeline every hour. Edgeline
 * cannot read the old page itself, but it can start that task early, over
 * the task's API trigger: a fire URL and a token made for that one task in
 * its settings (claude.ai/code/routines → the task → Edit → Trigger → API).
 *
 * Both live in the environment, never in code: CALL_SHEET_COPY_URL (the fire
 * URL) and CALL_SHEET_COPY_TOKEN. Off until both are set. The token can only
 * start that one task; it reads nothing.
 *
 * Each start is one Claude run, and a task takes at most 30 starts an hour,
 * so a press within a few minutes of the last one is turned away rather than
 * sent.
 */

const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]{10,64}\/fire$/;
export const COPY_COOLDOWN_MS = 5 * 60_000;

let lastFiredAt: number | null = null;

function config(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = (env.CALL_SHEET_COPY_URL ?? "").trim();
  const token = (env.CALL_SHEET_COPY_TOKEN ?? "").trim();
  // Only ever Anthropic's fire endpoint: the token is never sent anywhere else.
  return FIRE_URL.test(url) && token.length >= 20 ? { url, token } : null;
}

export function copyStatus(env: NodeJS.ProcessEnv = process.env): { configured: boolean; lastFiredAt: string | null } {
  return { configured: config(env) != null, lastFiredAt: lastFiredAt ? new Date(lastFiredAt).toISOString() : null };
}

export class RefreshError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Start the copy task. Resolves with the run's address; throws a RefreshError with a plain reason otherwise. */
export async function fireCopyTask(opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: number } = {}): Promise<{ startedAt: string; sessionUrl: string | null }> {
  const now = opts.now ?? Date.now();
  const cfg = config(opts.env);
  if (!cfg) throw new RefreshError("Refresh is not set up: CALL_SHEET_COPY_URL and CALL_SHEET_COPY_TOKEN are not set on the server.", 503);
  if (lastFiredAt && now - lastFiredAt < COPY_COOLDOWN_MS) {
    const min = Math.ceil((COPY_COOLDOWN_MS - (now - lastFiredAt)) / 60_000);
    throw new RefreshError(`Already started ${Math.max(1, Math.round((now - lastFiredAt) / 60_000))} min ago; try again in ${min} min.`, 429);
  }
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: "Started from Edgeline's Refresh now button." }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new RefreshError("Claude could not be reached to start the copy. Try again in a minute.", 502);
  }
  const body = (await res.json().catch(() => null)) as { claude_code_session_url?: string; error?: { message?: string } } | null;
  if (!res.ok) {
    const why =
      res.status === 401 ? "the token was refused (it may have been regenerated: update CALL_SHEET_COPY_TOKEN)"
      : res.status === 429 ? "the task's hourly limit is reached"
      : res.status === 400 ? "the task may be paused"
      : res.status === 404 ? "the task no longer exists"
      : `Claude answered ${res.status}`;
    throw new RefreshError(`The copy did not start: ${why}.`, res.status === 429 ? 429 : 502);
  }
  lastFiredAt = now;
  return { startedAt: new Date(now).toISOString(), sessionUrl: typeof body?.claude_code_session_url === "string" ? body.claude_code_session_url : null };
}

/** For tests: forget the last start. */
export const resetCopyCooldown = () => {
  lastFiredAt = null;
};

/* ------------------------------ the reader's PC ---------------------------- */

/**
 * "Run on PC" on a video: start the task that reads asked-for videos on the
 * reader's own computer, now instead of at its next hour. The same kind of
 * API trigger as the copy's, for a task that runs on that computer:
 * CALL_SHEET_PC_URL and CALL_SHEET_PC_TOKEN. Off until both are set, and the
 * video then waits for the PC's next scheduled run.
 */
export const PC_COOLDOWN_MS = 60_000;
let pcFiredAt: number | null = null;

function pcConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = (env.CALL_SHEET_PC_URL ?? "").trim();
  const token = (env.CALL_SHEET_PC_TOKEN ?? "").trim();
  return FIRE_URL.test(url) && token.length >= 20 ? { url, token } : null;
}

/** Start the PC's task. `started` false with a plain reason when it could not be: the video stays asked for. */
export async function firePcTask(opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: number } = {}): Promise<{ started: boolean; reason?: string }> {
  const now = opts.now ?? Date.now();
  const cfg = pcConfig(opts.env);
  if (!cfg) return { started: false, reason: "not set up" };
  // One run reads every video asked for: a second press within a minute rides on the first.
  if (pcFiredAt && now - pcFiredAt < PC_COOLDOWN_MS) return { started: true };
  try {
    const res = await (opts.fetchImpl ?? fetch)(cfg.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "experimental-cc-routine-2026-04-01", "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Started from Edgeline's Run on PC button: read the videos asked for (pcRun.state asked), nothing else." }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { started: false, reason: res.status === 401 ? "token refused" : res.status === 429 ? "hourly limit reached" : res.status === 404 ? "task not found" : `Claude answered ${res.status}` };
  } catch {
    return { started: false, reason: "Claude could not be reached" };
  }
  pcFiredAt = now;
  return { started: true };
}
export const resetPcCooldown = () => {
  pcFiredAt = null;
};
