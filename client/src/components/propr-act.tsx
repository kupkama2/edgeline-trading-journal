/** One action on the Propr account and its button: under an answer of the chat, and on the Propr page. */
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { apiRequest } from "@/lib/queryClient";

export const PROPR_LIVE = ["/api/call-sheet/propr/live"];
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
/**
 * What is left of a press that failed. A plain no ends it: the next is a new one. With no answer it is sent again under
 * the same number, so nothing goes out twice, and a no to a later try ("Busy") does not end it: that says nothing of the
 * first. Only the server's word that it is too old to be sent again does.
 */
const left = (press: Press, e: unknown): Press | undefined => (!nothingDone(e) ? { ...press, lost: true } : press.lost && !/too old/.test(String((e as Error)?.message)) ? press : undefined);

interface Press {
  nonce: string;
  of: string;
  /** A try of it got no answer: it may have been carried out. */
  lost?: boolean;
}
interface Sending {
  busy: boolean;
  done: string | null;
  error: string | null;
  /** The press under way or without an answer yet, and what it was for. */
  press?: Press;
}
const IDLE: Sending = { busy: false, done: null, error: null };
/** What became of each card of this visit: one closed and shown again is not a new one to press. A row of the page keeps only a press without an answer. */
const cards = new Map<string, Sending>();

/** Sends an act, each press under a number of its own. Sent again after a lost answer, the same act keeps its number; another act never gets it. */
export function useProprSend(card?: string, row = false) {
  const qc = useQueryClient();
  const [state, setState] = useState<Sending>(() => row ? { ...IDLE, press: cards.get(card ?? "")?.press } : (card && cards.get(card)) || IDLE);
  const now = useRef(state);
  const put = (x: Sending) => {
    now.current = x;
    if (card) cards.set(card, x);
    setState(x);
  };
  const send = async (act: DeskAct, check?: DeskCheck): Promise<boolean> => {
    if (now.current.busy) return false;
    const of = JSON.stringify(act);
    const press: Press = now.current.press?.of === of ? now.current.press : { of, nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}` };
    put({ busy: true, done: null, error: null, press });
    let ok = false;
    lastPress.at = Date.now();
    try {
      if (check?.live) {
        await apiRequest("POST", "/api/call-sheet/propr/live", { ...check.live, nonce: press.nonce });
        put({ busy: false, done: "Sent", error: null });
      } else {
        const out = (await (await apiRequest("POST", "/api/call-sheet/propr/desk", { act, nonce: press.nonce, at: check?.at })).json()) as { done: string };
        put({ busy: false, done: out.done, error: null });
      }
      ok = true;
    } catch (e) {
      put({ busy: false, done: null, error: plain(e), press: left(press, e) });
    }
    void qc.invalidateQueries({ queryKey: PROPR_LIVE });
    void qc.invalidateQueries({ queryKey: PROPR_DESK });
    return ok;
  };
  return { ...state, send };
}

export const actButton = "rounded border border-primary bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

/** What it would do, as the server says it, and the button that does it. */
export function ProprAct({ act, card, quiet }: { act: DeskAct; card: string; quiet?: boolean }) {
  const { busy, done, error, send } = useProprSend(card);
  const q = useQuery<DeskCheck>({
    queryKey: ["/api/call-sheet/propr/desk/check", card],
    queryFn: async () => (await apiRequest("POST", "/api/call-sheet/propr/desk/check", { act })).json(),
    // Asked as the card opens; the line it was pressed with stays.
    enabled: !done,
    staleTime: done || busy ? Infinity : 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Done, and opened again: the line went with the first showing.
  if (done && !q.data) return <p className="text-[12px] text-muted-foreground" data-testid="propr-act">{done}</p>;
  // Refused already: the answer it stands under says why.
  if (quiet && q.isError && nothingDone(q.error)) return null;
  return (
    <div className="space-y-1 rounded-md border border-border/60 p-2 text-[12px]" data-testid="propr-act">
      <p className="font-mono">{q.data ? q.data.line : q.isError ? plain(q.error, true) : "…"}</p>
      {q.data && (
        <div className="flex items-center gap-2 pt-1">
          <button type="button" disabled={busy || !!done} onClick={() => void send(act, q.data).then((ok) => void (ok || q.refetch()))} className={actButton} title="Goes to your Propr account when you press" data-testid="propr-act-press">
            {busy ? `${q.data.button}…` : done ?? q.data.button}
          </button>
          {error && <span className="text-[11px] text-loss">{error}</span>}
        </div>
      )}
    </div>
  );
}
