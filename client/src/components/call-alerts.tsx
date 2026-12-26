import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SessionResponse } from "@/components/login-gate";
import { chime, primeChimeOnTouch } from "@/components/ny-open";
import { useToast } from "@/hooks/use-toast";
import { useCallSheet } from "@/lib/call-sheet";
import { crossingAlerts, feedAlerts, openedAlerts, type CallAlert } from "@shared/call-sheet-alerts";
import type { Feed } from "@shared/call-sheet-desk";

/* On unless switched off, on this device. */
const ON_KEY = "edgeline.calls.alerts";
const TOLD_KEY = "edgeline.calls.alerts-told";
const subs = new Set<() => void>();
const readOn = (): boolean => {
  try {
    return localStorage.getItem(ON_KEY) !== "0";
  } catch {
    return true;
  }
};
export function setCallAlerts(on: boolean): void {
  try {
    localStorage.setItem(ON_KEY, on ? "1" : "0");
  } catch {
    /* not kept */
  }
  subs.forEach((f) => f());
}
export const useCallAlertsOn = (): boolean =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    readOn,
    readOn,
  );

function readTold(): string[] | null {
  try {
    const raw = localStorage.getItem(TOLD_KEY);
    const list = raw ? JSON.parse(raw) : null;
    return Array.isArray(list) ? list.map(String) : null;
  } catch {
    return null;
  }
}
const writeTold = (keys: string[]) => {
  try {
    localStorage.setItem(TOLD_KEY, JSON.stringify(keys.slice(-600)));
  } catch {
    /* told again next time */
  }
};

/** The switch on the Call Sheet: sound and desktop alerts for new calls and for trades reaching a price. */
export function CallAlertsSwitch() {
  const on = useCallAlertsOn();
  const [perm, setPerm] = useState<string>(() => (typeof Notification === "undefined" ? "unsupported" : Notification.permission));
  const ask = perm === "default";
  const press = () => {
    if (on && !ask) return setCallAlerts(false);
    setCallAlerts(true);
    chime();
    if (ask) void Notification.requestPermission().then(setPerm, () => setPerm("denied"));
  };
  return (
    <button type="button" onClick={press} aria-pressed={on} className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary" title="A sound and a desktop notification for a new call, and when a tracked trade reaches its limit, stop or target. Works while Edgeline is open in a tab." data-testid="button-call-alerts">
      {!on ? "Alerts off" : ask ? "Alerts on · allow desktop" : "Alerts on"}
    </button>
  );
}

function tell(fresh: CallAlert[], toast: ReturnType<typeof useToast>["toast"]) {
  chime();
  const open = (a: CallAlert) => {
    window.focus();
    const [tab, arg] = a.to.split("/");
    window.location.hash = `#/calls${tab ? `/${tab}${arg ? `/${encodeURIComponent(arg)}` : ""}` : ""}`;
  };
  fresh.slice(0, 4).forEach((a) => {
    toast({ title: a.title, description: a.body || undefined });
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        const n = new Notification(a.title, { body: a.body, tag: a.key });
        n.onclick = () => open(a);
      } catch {
        /* a tab that may not */
      }
    }
  });
}

function Watcher() {
  // Each symbol's last bar is all an alert looks at: every page used to download every candle for it.
  const sheet = useCallSheet("last");
  const { toast } = useToast();
  // The first click or key wakes the sound, so it can ring later in a tab left alone.
  useEffect(() => primeChimeOnTouch(), []);
  const feed = (sheet.data?.meta.feed as Feed | undefined) ?? null;
  const keys = sheet.data?.meta.dismissed?.keys as string[] | undefined;
  useEffect(() => {
    if (!sheet.data) return;
    // Only what a trade does: one opened (or its limit placed or reached), its stop hit, its target hit.
    // Calls, levels, bias and videos ring for nothing: they are read on the page. One alert per key.
    const trade = (k?: string) => k === "trade_open";
    const dismissed = new Set(keys ?? []);
    const all = [...feedAlerts(feed ? { ...feed, items: (feed.items ?? []).filter((i) => trade(i.kind)) } : feed, sheet.ctx, dismissed), ...openedAlerts(sheet.ctx), ...crossingAlerts(sheet.ctx)];
    const now = all.filter((a, i) => all.findIndex((b) => b.key === a.key) === i);
    const told = readTold();
    // The first time on this device: what is already there is not news.
    if (told == null) return writeTold(now.map((a) => a.key));
    const fresh = now.filter((a) => !told.includes(a.key));
    if (!fresh.length) return;
    writeTold([...told, ...fresh.map((a) => a.key)]);
    tell(fresh, toast);
  }, [sheet.data, sheet.ctx, feed, keys, toast]);
  return null;
}

/**
 * The Call Sheet's alerts, from any page: the owner's, while switched on.
 * It reads the sheet a few seconds after the app opens, so the page the
 * reader came for loads first.
 */
export function CallAlerts() {
  const admin = useQuery<SessionResponse>({ queryKey: ["/api/session"] }).data?.admin === true;
  const on = useCallAlertsOn();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 5000);
    return () => clearTimeout(t);
  }, []);
  return admin && on && ready ? <Watcher /> : null;
}
