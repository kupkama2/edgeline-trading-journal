/** One action on the Propr account and its button: under an answer of the chat, and on the Propr page. */
import { useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { apiRequest } from "@/lib/queryClient";

export const PROPR_LIVE = ["/api/call-sheet/propr/live"];
/** How each call stands in Pilot and Propr: asked again after anything done on the account. */
export const CALL_LINKS = ["/api/call-sheet/links"];
/** The chosen coaches' trades on a Hyperliquid sub-account. */
export const HL_COACH = ["/api/call-sheet/hl-coach"];
export const PROPR_DESK = ["/api/call-sheet/propr/desk"];

/** When something was last pressed (ms): the page asks sooner for a while after (livePollMs). */
export const lastPress = { at: 0 };

/** The server's own words out of a failed request. A press that got no answer may have been carried out all the same. */
export const plain = (e: unknown, read = false): string => {
  if (e instanceof TypeError) return read ? "No answer." : "No answer. It may have gone through.";
  const raw = String((e as Error)?.message ?? e).replace(/^\d+: /, "");
  return raw.match(/"message":"((?:[^"\\]|\\.)+)"/)?.[1].replace(/\\"/g, '"') ?? raw;
};
/** Refused, with nothing done by that request. */
const nothingDone = (e: unknown) => /^4\d\d: /.test(String((e as Error)?.message ?? e));

interface Sending {
  busy: boolean;
  done: string | null;
  error: string | null;
}
const IDLE: Sending = { busy: false, done: null, error: null };
/**
 * What became of the last press on each card and row of this visit. Kept beside the page, not in it: closed or left while
 * one is on its way and shown again, it is still on its way there, and its answer still shows.
 */
const said = new Map<string, Sending>();
/** Clears an answer that no longer says how things stand. One on its way stays, and so does the number of a lost one. */
export const clearSaid = (card: string) => {
  if (!said.has(card) || said.get(card)!.busy) return;
  said.delete(card);
  watching.forEach((f) => f());
};
/** The same for every card whose name begins so. */
export const clearSaidOf = (start: string) => Array.from(said.keys()).filter((card) => card.startsWith(start)).forEach(clearSaid);
const watching = new Set<() => void>();
const watch = (f: () => void) => (watching.add(f), () => void watching.delete(f));
/** The presses that got no answer, by where they were made and what they do: each may have been carried out. */
const lost = new Map<string, { nonce: string; act: DeskAct }>();

/**
 * Sends an act from one card or row, one at a time, each press under a number of its own. A plain no ends it: the next is
 * a new one. With no answer it is sent again under the same number, so nothing goes out twice, and a no to a later try
 * ("Busy") does not end it: that says nothing of the first. Only the server's word that it is too old to be sent again
 * does. Another act never gets it.
 */
export function useProprSend(card: string) {
  const qc = useQueryClient();
  const now = () => said.get(card) ?? IDLE;
  const state = useSyncExternalStore(watch, now, now);
  const put = (x: Sending) => {
    said.set(card, x);
    watching.forEach((f) => f());
  };
  const send = async (act: DeskAct, check?: DeskCheck): Promise<boolean> => {
    if (now().busy) return false;
    const of = `${card} ${JSON.stringify(act)}`;
    const nonce = lost.get(of)?.nonce ?? `${Date.now()}-${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`;
    // A stop set after another one is asked for anew, also when it is the one before that: under its old number it would count as done.
    if (act.do === "protect") lost.forEach((x, k) => k !== of && x.act.do === "protect" && x.act.position === act.position && lost.delete(k));
    put({ busy: true, done: null, error: null });
    let ok = false;
    lastPress.at = Date.now();
    try {
      if (check?.hl) {
        await apiRequest("POST", HL_COACH[0], { ...check.hl, key: nonce });
        put({ busy: false, done: "Sent", error: null });
      } else if (check?.live) {
        await apiRequest("POST", "/api/call-sheet/propr/live", { ...check.live, nonce });
        put({ busy: false, done: "Sent", error: null });
      } else {
        const out = (await (await apiRequest("POST", "/api/call-sheet/propr/desk", { act, nonce, at: check?.at })).json()) as { done: string };
        put({ busy: false, done: out.done, error: null });
      }
      lost.delete(of);
      ok = true;
    } catch (e) {
      if (!nothingDone(e)) lost.set(of, { nonce, act });
      else if (/too old/.test(String((e as Error)?.message))) lost.delete(of);
      put({ busy: false, done: null, error: plain(e) });
    }
    void qc.invalidateQueries({ queryKey: PROPR_LIVE });
    void qc.invalidateQueries({ queryKey: PROPR_DESK });
    void qc.invalidateQueries({ queryKey: HL_COACH });
    void qc.invalidateQueries({ queryKey: CALL_LINKS });
    return ok;
  };
  return { ...state, send };
}

export const actButton = "rounded border border-primary bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

/** What it would do, as the server says it, and the button that does it. `every`: worked out anew so often (ms), for an order at the price now. */
export function ProprAct({ act, card, quiet, every }: { act: DeskAct; card: string; quiet?: boolean; every?: number }) {
  const { busy, done, error, send } = useProprSend(card);
  const q = useQuery<DeskCheck>({
    queryKey: ["/api/call-sheet/propr/desk/check", card],
    queryFn: async () => (await apiRequest("POST", "/api/call-sheet/propr/desk/check", { act })).json(),
    // Asked as the card opens; the line it was pressed with stays.
    enabled: !done,
    staleTime: done || busy ? Infinity : 0,
    refetchInterval: every && !busy ? every : false,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Done, and opened again: the line went with the first showing.
  if (done && !q.data) return <p className="text-[12px] text-muted-foreground" data-testid="propr-act">{done}</p>;
  // Refused already: the answer it stands under says why.
  if (quiet && q.isError && nothingDone(q.error)) return null;
  // Worked out anew and refused by now: the line and button of before no longer hold.
  const off = !!every && q.isError && !done && !busy;
  return (
    <div className="space-y-1 rounded-md border border-border/60 p-2 text-[12px]" data-testid="propr-act">
      <p className="font-mono">{q.data && !off ? q.data.line : q.isError ? plain(q.error, true) : "…"}</p>
      {q.data && !off && (
        <div className="flex items-center gap-2 pt-1">
          <button type="button" disabled={busy || !!done} onClick={() => void send(act, q.data).then((ok) => void (ok || q.refetch()))} className={actButton} title={`Goes to ${q.data.hl ? "Hyperliquid" : "your Propr account"} when you press`} data-testid="propr-act-press">
            {busy ? `${q.data.button}…` : done ?? q.data.button}
          </button>
          {error && <span className="text-[11px] text-loss">{error}</span>}
        </div>
      )}
      {off && error && <p className="text-[11px] text-loss">{error}</p>}
    </div>
  );
}
