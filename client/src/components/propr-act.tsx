/** One action on the Propr account and its button: under an answer of the chat, and on the Propr page. */
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { apiRequest } from "@/lib/queryClient";

export const PROPR_LIVE = ["/api/call-sheet/propr/live"];
export const PROPR_DESK = ["/api/call-sheet/propr/desk"];

/** The server's own words out of a failed request. */
export const plain = (e: unknown): string => {
  const raw = String((e as Error)?.message ?? e).replace(/^\d+: /, "");
  return raw.match(/"message":"((?:[^"\\]|\\.)+)"/)?.[1].replace(/\\"/g, '"') ?? raw;
};
/** Refused, with nothing done: the next press is a new one. After any other failure the same press is sent again, so nothing goes out twice. */
const nothingDone = (e: unknown) => /^4\d\d: /.test(String((e as Error)?.message ?? e));

/** Sends an act, each press under a number of its own. */
export function useProprSend() {
  const qc = useQueryClient();
  const nonce = useRef<string | null>(null);
  const [state, setState] = useState<{ busy: boolean; done: string | null; error: string | null }>({ busy: false, done: null, error: null });
  const send = async (act: DeskAct, check?: DeskCheck): Promise<boolean> => {
    setState({ busy: true, done: null, error: null });
    let ok = false;
    try {
      if (check?.live) {
        await apiRequest("POST", "/api/call-sheet/propr/live", check.live);
        setState({ busy: false, done: "Sent", error: null });
      } else {
        nonce.current ??= `${Date.now()}-${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`;
        const out = (await (await apiRequest("POST", "/api/call-sheet/propr/desk", { act, nonce: nonce.current })).json()) as { done: string };
        nonce.current = null;
        setState({ busy: false, done: out.done, error: null });
      }
      ok = true;
    } catch (e) {
      if (nothingDone(e)) nonce.current = null;
      setState({ busy: false, done: null, error: plain(e) });
    }
    void qc.invalidateQueries({ queryKey: PROPR_LIVE });
    void qc.invalidateQueries({ queryKey: PROPR_DESK });
    return ok;
  };
  return { ...state, send };
}

export const actButton = "rounded border border-primary bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

/** What it would do, as the server says it, and the button that does it. */
export function ProprAct({ act, quiet }: { act: DeskAct; quiet?: boolean }) {
  const { busy, done, error, send } = useProprSend();
  const q = useQuery<DeskCheck>({
    queryKey: ["/api/call-sheet/propr/desk/check", JSON.stringify(act)],
    queryFn: async () => (await apiRequest("POST", "/api/call-sheet/propr/desk/check", { act })).json(),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Refused already: the answer it stands under says why.
  if (quiet && q.isError && nothingDone(q.error)) return null;
  return (
    <div className="space-y-1 rounded-md border border-border/60 p-2 text-[12px]" data-testid="propr-act">
      <p className="font-mono">{q.data ? q.data.line : q.isError ? plain(q.error) : "…"}</p>
      {q.data && (
        <div className="flex items-center gap-2 pt-1">
          <button type="button" disabled={busy || !!done} onClick={() => void send(act, q.data)} className={actButton} title="Goes to your Propr account when you press" data-testid="propr-act-press">
            {busy ? `${q.data.button}…` : done ?? q.data.button}
          </button>
          {error && <span className="text-[11px] text-loss">{error}</span>}
        </div>
      )}
    </div>
  );
}
