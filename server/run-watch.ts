import { localParts } from "@shared/call-sheet-intake";
import { callSheetStore as store } from "./storage";
import { sendTelegram } from "./telegram";

/**
 * The hourly Discord run happens on the owner's PC and says it began in meta/pcRunner. When it has not for an hour and a
 * half (a run missed, not one that is late), he is told once on Telegram, and once more when it is back. The watch is
 * here and not there, so it also sees the PC being off.
 */
const QUIET_MS = 90 * 60_000;
const LOOK_EVERY_MS = 5 * 60_000;
/** Between midnight and half past eight in his morning nothing is said, so that a PC that slept has had its first run; what is still so is said then. */
const MORNING_MIN = 8 * 60 + 30;

type Tell = (text: string) => Promise<boolean>;
const field = async (id: string, key: string): Promise<unknown> => JSON.parse((await store.get("meta", id, true))?.body ?? "{}")[key];
const clock = (ms: number, now: number) => {
  const at = localParts(ms);
  return `${at.date === localParts(now).date ? "" : `${at.date.slice(8)}.${at.date.slice(5, 7)}. `}${String(Math.floor(at.min / 60)).padStart(2, "0")}:${String(at.min % 60).padStart(2, "0")}`;
};

export async function watchRun(now = Date.now(), tell: Tell = sendTelegram): Promise<"down" | "back" | null> {
  if (localParts(now).min < MORNING_MIN) return null;
  const last = Date.parse(String(await field("pcRunner", "lastRunAt")));
  // It never ran: there is nothing to miss.
  if (!Number.isFinite(last)) return null;
  const down = now - last > QUIET_MS;
  const told = (await field("pcWatch", "down")) === true;
  if (down === told) return null;
  const say = (is: boolean) => store.set("meta", "pcWatch", JSON.stringify({ down: is }), new Date(now).toISOString());
  // Noted before it is sent, so that a note that cannot be saved does not send it again at every look; taken back when it did not go out.
  await say(down);
  const sent = await tell(down ? `Edgeline: no hourly Discord run since ${clock(last, now)}. New calls are not coming in. Is the PC on?` : `Edgeline: the hourly Discord run is back, ${clock(last, now)}.`);
  if (!sent) await say(told);
  return sent ? (down ? "down" : "back") : null;
}

export function startRunWatch(): void {
  let looking = false;
  setInterval(() => {
    if (looking) return;
    looking = true;
    void watchRun().catch((err) => console.error(`[run-watch] ${String(err?.message ?? err).slice(0, 200)}`)).finally(() => (looking = false));
  }, LOOK_EVERY_MS).unref();
}
