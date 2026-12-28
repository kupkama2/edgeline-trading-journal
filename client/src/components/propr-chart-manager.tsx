import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { fmtMoney, fmtR } from "@shared/metrics";
import { matchesReview, previewChange, riskText, trailOnce, type Adjustment, type ManagedPosition } from "@/lib/propr-position";
import { apiRequest } from "@/lib/queryClient";
import { PROPR_DESK, PROPR_LIVE, actButton, clearSaid, plain, useProprSend } from "./propr-act";
import { num } from "./trade-shared";
import type { LevelField } from "./chart-levels";

const button = "rounded px-2 py-1 text-xs hover:bg-secondary aria-pressed:bg-secondary disabled:opacity-40";
type Draft = { base: string; kind: Adjustment; raw: string; review?: boolean; moving?: boolean };
const snapshot = (p: ManagedPosition) => JSON.stringify([p.position, p.id, p.side, p.entry, p.qty, p.stop, p.target, p.gap, p.initial]);

/** How long an accepted change may take to show at the exchange before the controls come back. */
const SHOWS_MS = 75_000;
/** Where each position was last sent from: kept beside the page, as the answers are. */
const sentFrom = new Map<string, string>();

/** Venue prices throughout. Convert only at the chart boundary. Dragging never sends a request. */
export function useChartManager(p: ManagedPosition | undefined, bars: readonly { h: number; l: number }[]) {
  const [draft, setDraft] = useState<Draft>();
  const [expired, setExpired] = useState(false);
  const base = p ? snapshot(p) : "";
  const d = draft?.base === base ? draft : undefined;
  const card = "chart " + base;
  const { busy, done, error, send } = useProprSend(card);
  const [late, setLate] = useState(false);
  const qc = useQueryClient();
  // Released lines are drawn anew, also where the release was refused.
  const [released, setReleased] = useState(0);
  // Accepted, but refused by Propr since, or rounded to the level already there: the levels never change, so say so.
  useEffect(() => {
    if (!done) return;
    let gone = false;
    const timer = setTimeout(async () => {
      // Read once more first: a page in the background has not been asking.
      await Promise.allSettled([PROPR_DESK, PROPR_LIVE].map((queryKey) => qc.refetchQueries({ queryKey })));
      if (gone) return;
      clearSaid(card);
      setDraft(undefined);
      setLate(true);
    }, SHOWS_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [card, done, qc]);
  useEffect(() => {
    setExpired(false);
    if (!p) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, p.until - Date.now()));
    return () => clearTimeout(timer);
  }, [p?.until]);
  useEffect(() => {
    setDraft(undefined);
    setLate(false);
    if (!p) return;
    // The levels changed, so the answer has been seen: the same levels later are a new start.
    const from = sentFrom.get(p.position);
    if (!from || from === card) return;
    clearSaid(from);
    sentFrom.delete(p.position);
  }, [base]);
  const kind = d?.kind ?? "stop";
  const value = Number(d?.raw);
  const preview = p ? previewChange(p, kind, value) : null;
  const act: DeskAct | undefined =
    !p || !preview ? undefined : kind === "cut" ? { do: "trade", id: p.id, act: "cut", pct: value } : { do: "trade", id: p.id, act: "edit", [kind]: value };
  const check = useQuery<DeskCheck>({
    queryKey: ["/api/call-sheet/propr/desk/check", "chart", base, d?.review ? act : null],
    enabled: !!act && !!d?.review && !done && !busy && !expired,
    queryFn: async () => (await apiRequest("POST", "/api/call-sheet/propr/desk/check", { act })).json(),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  if (!p) return null;
  const checked = matchesReview(check.data, p.id, kind, value) && check.isFetchedAfterMount;
  const disabled = busy || !!done || expired;
  const open = (kind: Adjustment, price?: number, moving = false) => {
    if (disabled) return;
    setLate(false);
    setDraft({ base, kind, raw: String(price ?? (kind === "cut" ? 50 : p[kind] ?? "")), moving });
  };
  const drag = (field: LevelField, price?: number, released = true) => {
    if (field !== "initialStop" && field !== "initialTarget") return;
    if (released) setReleased((n) => n + 1);
    open(field === "initialStop" ? "stop" : "target", price == null ? undefined : Number((price - p.gap).toPrecision(10)), !released);
  };
  const trail = trailOnce(p, bars);
  const be = (p.side === "long" ? p.stop < p.entry : p.stop > p.entry) && previewChange(p, "stop", p.entry);
  const ghost =
    !expired && d && preview && kind !== "cut" ? { kind, price: value + p.gap, moving: d.moving, label: done ? "Submitted" : "Preview" } : undefined;
  const submit = () => {
    if (!act || !d?.review || !checked || !check.data?.live || !check.isSuccess || check.isFetching || disabled || Date.now() >= p.until) return;
    if (Date.now() - check.dataUpdatedAt > 60_000) {
      void check.refetch();
      return;
    }
    sentFrom.set(p.position, card);
    void send(act, check.data);
  };
  const panel = (
    <div
      className="flex flex-wrap items-center gap-1 max-sm:[&_button]:min-h-9 border-t border-border px-2 py-1 text-xs tabular-nums"
      data-testid="position-management"
    >
      {done ? (
        <span role="status">Submitted · waiting for updated exchange levels</span>
      ) : busy ? (
        <span role="status">Sending…</span>
      ) : expired ? (
        <span role="status">Waiting for fresh account data</span>
      ) : !d ? (
        <>
          <button className={button} type="button" onClick={() => open("stop")} title="Drag SL or TP, or right-click the chart">
            Manage position
          </button>
          {late && <span role="status">Last change not seen at the exchange. Check the levels.</span>}
        </>
      ) : (
        <>
          <span className="text-muted-foreground">Propr</span>
          {!d.review && (
            <>
              <button type="button" className={button} aria-pressed={kind === "stop"} onClick={() => open("stop")}>
                SL
              </button>
              <button type="button" className={button} aria-pressed={kind === "target"} onClick={() => open("target")}>
                TP
              </button>
              <button type="button" className={button} disabled={!be} onClick={() => open("stop", p.entry)}>
                Breakeven
              </button>
              <button
                type="button"
                className={button}
                disabled={trail == null}
                title="Tighten once to the extreme of the last three completed candles"
                onClick={() => open("stop", trail ?? undefined)}
              >
                Trail once
              </button>
              <button type="button" className={button} aria-pressed={kind === "cut"} onClick={() => open("cut")}>
                Partial close
              </button>
              <label>
                {kind === "cut" ? "Close %" : kind === "stop" ? "Stop" : "Target"}{" "}
                <input
                  className="w-28 rounded border border-border bg-background px-2 py-1"
                  inputMode="decimal"
                  value={d.raw}
                  onChange={(e) => setDraft({ ...d, raw: e.target.value })}
                />
              </label>
              {kind !== "cut" && !!p.gap && Number.isFinite(value) && <span>Chart {num(value + p.gap)}</span>}
            </>
          )}
          {preview ? (
            <span className="px-2" role="status" title="Remaining position before costs, in units of initial risk">
              {preview.risk > 0 && "Risk "}
              {riskText(preview.risk)} · {kind === "target" ? "TP " + fmtMoney(preview.result) : "At SL"} {fmtR(preview.r)}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {kind === "cut" ? "Enter 5–95%" : value === p[kind] ? "Exchange level" : "Check price against market"}
            </span>
          )}
          {preview && p.replaces[kind] && (
            <span title={kind === "stop" ? "Your stop stands over the coach's from then on. Empty the stop under More actions to go back." : undefined}>{p.replaces[kind]}</span>
          )}
          {!d.review ? (
            <button className={actButton} type="button" disabled={!preview || d.moving} onClick={() => setDraft({ ...d, review: true })}>
              Review
            </button>
          ) : (
            preview &&
            (check.isError ? (
              <span role="alert">{plain(check.error, true)}</span>
            ) : check.isFetching || !check.data ? (
              <span>Checking…</span>
            ) : !checked ? (
              <span role="alert">Review mismatch. Cancel and check the position.</span>
            ) : (
              <>
                <span>{check.data.line}</span>
                <button type="button" className={actButton} onClick={submit}>
                  Send to Propr
                </button>
              </>
            ))
          )}
          {error && (
            <span role="alert" className="text-loss">
              {error}
            </span>
          )}
          <button type="button" className={button} onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        </>
      )}
    </div>
  );
  return { panel, drafting: !!d && !done, ghost, released, drag: disabled ? undefined : drag, open: () => open("stop") };
}
