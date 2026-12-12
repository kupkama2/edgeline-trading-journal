/**
 * The AI check: one button, on the Terminal under the order ticket and on a journal trade. On the Terminal it
 * measures the drawn setup against the levels on the chart and the trend on four timeframes; on a trade it reads
 * the plan, the trend at the entry, the management and the notes. Either way a model holds it against the
 * coaches' rule cards, and the answer opens in a dialog: a verdict, what is wrong, and who of the coaches would
 * take it or not. Nothing is sent, and nothing is paid, until the button is pressed.
 */
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import { apiRequest, apiUrl } from "@/lib/queryClient";
import { said } from "@/lib/format";
import { scopedKey } from "@/lib/scoped-storage";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CheckResult } from "@shared/coach-check";

export type CheckRequest = { text: string; image: { media: "image/jpeg" | "image/png"; data: string } | null };

/** The Terminal's check: the setup built on the page, or the reason it cannot be. */
export const askSetup = (build: () => Promise<CheckRequest | string>) => async (model: string): Promise<CheckResult> => {
  const req = await build();
  if (typeof req === "string") throw new Error(req);
  return (await apiRequest("POST", "/api/coach-check", { model, text: req.text, image: req.image })).json();
};
/** A journal trade's review: the server reads the trade itself. */
export const askTrade = (id: number) => async (model: string): Promise<CheckResult> => (await apiRequest("POST", `/api/coach-check/trade/${id}`, { model })).json();
type Info = { enabled: boolean; models: { id: string; label: string }[]; defaultModel: string; coaches: number };

const MODEL_KEY = () => scopedKey("edgeline.coachCheck.model");
const VERDICT: Record<CheckResult["verdict"], { word: string; tone: string }> = {
  take: { word: "Take it", tone: "text-gain" },
  wait: { word: "Wait", tone: "text-amber-500" },
  skip: { word: "Skip it", tone: "text-loss" },
};

export function CoachCheck({ ask, label = "AI check", what = "setup", className = "" }: { ask: (model: string) => Promise<CheckResult>; label?: string; what?: "setup" | "trade"; className?: string }) {
  // 404 for anyone the chat is not lent to: then there is no button at all.
  const info = useQuery<Info | null>({
    queryKey: ["/api/coach-check"],
    queryFn: async () => {
      const res = await fetch(apiUrl("/api/coach-check"), { credentials: "include" });
      return res.ok ? res.json() : null;
    },
    staleTime: 10 * 60_000,
  });
  const [model, setModelState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(MODEL_KEY());
    } catch {
      return null;
    }
  });
  const setModel = (m: string) => {
    setModelState(m);
    try {
      localStorage.setItem(MODEL_KEY(), m);
    } catch {
      /* not kept */
    }
  };
  const [open, setOpen] = useState(false);
  const check = useMutation<CheckResult, Error, string>({ mutationFn: (m) => ask(m) });

  const i = info.data;
  if (!i) return null;
  const chosen = i.models.some((m) => m.id === model) ? model! : i.defaultModel;
  const go = (m = chosen) => {
    setOpen(true);
    check.mutate(m);
  };
  const r = check.data;
  const forIt = r?.coaches.filter((c) => c.stance === "take") ?? [];
  const against = r?.coaches.filter((c) => c.stance === "against") ?? [];

  return (
    <>
      <button
        type="button"
        onClick={() => go()}
        disabled={!i.enabled || check.isPending}
        title={i.enabled ? (what === "trade" ? `Review this trade against the trend at the entry, its management and your ${i.coaches} coaches' rules` : `Check this setup against the trend, the levels and your ${i.coaches} coaches' rules`) : "The AI check needs ANTHROPIC_API_KEY on the server"}
        className={`flex w-full items-center justify-center gap-1.5 rounded border border-border/60 py-1.5 text-[12px] font-medium text-sky-400 transition-colors hover:bg-secondary disabled:opacity-40 ${className}`}
        data-testid="button-coach-check"
      >
        {check.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
        {label}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto" data-testid="dialog-coach-check">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              {label}
              <span className="ml-auto flex gap-1 pr-6">
                {i.models.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    disabled={check.isPending}
                    onClick={() => {
                      setModel(m.id);
                      if (m.id !== r?.model) go(m.id);
                    }}
                    className={`rounded px-1.5 py-0.5 text-[11px] font-normal transition-colors ${chosen === m.id ? "bg-secondary text-foreground" : "text-sky-400 hover:bg-secondary/60"}`}
                    data-testid={`button-coach-check-model-${m.label.toLowerCase()}`}
                  >
                    {m.label}
                  </button>
                ))}
              </span>
            </DialogTitle>
          </DialogHeader>

          {check.isPending && (
            <p className="flex items-center gap-2 py-6 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {what === "trade" ? "Reading the trade and the coaches' rules…" : "Reading the chart and the coaches' rules…"}
            </p>
          )}
          {check.isError && <p className="text-[12px] text-amber-500" data-testid="text-coach-check-error">{said(check.error)}</p>}

          {r && (
            <div className="space-y-3 text-[12px]" data-testid="coach-check-result">
              <p>
                <b className={`mr-2 text-sm ${VERDICT[r.verdict].tone}`} data-testid="text-coach-check-verdict">{VERDICT[r.verdict].word}</b>
                {r.summary}
              </p>
              {r.warnings.length > 0 && (
                <ul className="space-y-1" data-testid="list-coach-check-warnings">
                  {r.warnings.map((w, n) => (
                    <li key={n} className="flex gap-2">
                      <span className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${w.high ? "bg-loss" : "bg-amber-500"}`} />
                      <span>{w.text}</span>
                    </li>
                  ))}
                </ul>
              )}
              {[
                [what === "trade" ? "Would have taken it" : "Would take it", forIt, "text-gain"],
                ["Against it", against, "text-loss"],
              ].map(([label, xs, tone]) =>
                (xs as CheckResult["coaches"]).length ? (
                  <div key={label as string}>
                    <p className={`mb-1 text-[11px] uppercase tracking-wider ${tone}`}>{label as string}</p>
                    <ul className="space-y-1">
                      {(xs as CheckResult["coaches"]).map((c) => (
                        <li key={c.id} data-testid={`coach-check-${c.id}`}>
                          <b className="font-medium">{c.name}</b> <span className="text-muted-foreground">{c.why}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null,
              )}
              <p className="text-right text-[11px] text-muted-foreground">
                {i.models.find((m) => m.id === r.model)?.label ?? r.model}
                {r.cents != null ? ` · ${r.cents < 1 ? "<1" : r.cents.toFixed(1)}¢` : ""}
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
