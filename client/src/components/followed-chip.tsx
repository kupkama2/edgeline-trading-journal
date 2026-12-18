import { SymbolIcon } from "@/components/symbol-icon";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowDownRight, ArrowUpRight, BellRing } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { fmtAmount } from "@shared/metrics";
import type { MoveEvent } from "@shared/position-moves";

/**
 * The followed portfolios in the header: a bell that counts the positions
 * Sigil Core and Astekz have opened or closed since they were last looked
 * at. A new one is a toast and, once allowed, a desktop notification. Like
 * the calendar's alerts they need a tab of the journal open; a closed
 * browser hears nothing.
 *
 * What has been seen is kept in this browser, so a phone and a desk each
 * tell it once. The first time, only the last three days count as news:
 * a month of history arriving at once is not a notification.
 */
const SEEN_KEY = "edgeline.followed.seen";
const TOLD_KEY = "edgeline.followed.told";
const FRESH_DAYS = 3;
const NAMES: Record<MoveEvent["portfolio"], string> = { sigil: "Sigil Core", astekz: "Astekz" };

function readSet(key: string): Set<string> | null {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? null : new Set(JSON.parse(raw) as string[]);
  } catch {
    return null;
  }
}
function writeSet(key: string, ids: Iterable<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(ids).slice(-400)));
  } catch {
    /* nothing to remember with */
  }
}

/** The moves already looked at, in this browser; and a way to mark more, which the bell hears at once. */
export const SEEN_EVENT = "edgeline:followed-seen";
export const followedSeen = (): Set<string> => readSet(SEEN_KEY) ?? new Set();
export function markFollowedSeen(ids: Iterable<string>): void {
  writeSet(SEEN_KEY, [...Array.from(followedSeen()), ...Array.from(ids)]);
  window.dispatchEvent(new Event(SEEN_EVENT));
}

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString([], { day: "numeric", month: "short" });
const line = (e: MoveEvent) => `${NAMES[e.portfolio]} ${e.kind === "opened" ? "opened" : "closed"} ${e.symbol}`;

export function FollowedChip() {
  const { toast } = useToast();
  // Owner-only on the server: anyone else gets a 404 and no bell.
  const q = useQuery<{ events: MoveEvent[] }>({ queryKey: ["/api/followed/moves"], refetchInterval: 10 * 60_000, retry: false });
  const events = useMemo(() => q.data?.events ?? [], [q.data]);
  const [seen, setSeen] = useState<Set<string>>(() => readSet(SEEN_KEY) ?? new Set());
  const [open, setOpen] = useState(false);
  // Marked as seen somewhere else on the page (the Today list): count again.
  useEffect(() => {
    const on = () => setSeen(followedSeen());
    window.addEventListener(SEEN_EVENT, on);
    return () => window.removeEventListener(SEEN_EVENT, on);
  }, []);
  const [perm, setPerm] = useState<string>(() => (typeof Notification === "undefined" ? "unsupported" : Notification.permission));

  // First time in this browser: everything older than a few days counts as seen.
  useEffect(() => {
    if (!q.data || readSet(SEEN_KEY) != null) return;
    const cut = new Date(Date.now() - FRESH_DAYS * 86400_000).toISOString().slice(0, 10);
    const old = events.filter((e) => e.date < cut).map((e) => e.id);
    writeSet(SEEN_KEY, old);
    setSeen(new Set(old));
  }, [q.data, events]);

  const unseen = useMemo(() => events.filter((e) => !seen.has(e.id)), [events, seen]);

  // Told once per event, however many times the list is read.
  useEffect(() => {
    if (!q.data || readSet(SEEN_KEY) == null) return;
    const told = readSet(TOLD_KEY) ?? new Set<string>();
    // Against what is stored, not this render's state: on the first visit the old events are marked seen in this same pass, and the state has not caught up.
    const stored = readSet(SEEN_KEY) ?? new Set<string>();
    const fresh = events.filter((e) => !stored.has(e.id) && !told.has(e.id));
    if (!fresh.length) return;
    writeSet(TOLD_KEY, [...Array.from(told), ...fresh.map((e) => e.id)]);
    const title = fresh.length === 1 ? line(fresh[0]) : `${fresh.length} position changes in the followed portfolios`;
    const body = fresh.length === 1 ? (fresh[0].name !== fresh[0].symbol ? fresh[0].name : "") : fresh.slice(0, 4).map(line).join(" · ");
    toast({ title, description: body || undefined });
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        new Notification(title, { body, tag: `followed-${fresh[0].id}` });
      } catch {
        /* a tab that may not */
      }
    }
  }, [q.data, events, unseen, toast]);

  const markAll = () => {
    markFollowedSeen(events.map((e) => e.id));
    setSeen(followedSeen());
  };
  const allow = async () => {
    try {
      setPerm(await Notification.requestPermission());
    } catch {
      setPerm("denied");
    }
  };

  if (!q.data || events.length === 0) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        // Closing the list is having read it.
        if (!o && unseen.length) markAll();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`relative flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[12px] transition-colors ${unseen.length ? "border-sky-500/60 bg-sky-500/10 text-sky-400" : "border-border text-muted-foreground hover:text-foreground"}`}
          aria-label={unseen.length ? `${unseen.length} new position changes in the followed portfolios` : "Followed portfolios: position changes"}
          data-testid="chip-followed"
        >
          <BellRing className="h-3.5 w-3.5" />
          {unseen.length > 0 && (
            <span className="font-mono font-semibold" data-testid="chip-followed-count">
              {unseen.length}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-1rem)] p-3" data-testid="popover-followed">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm font-semibold">Followed portfolios</p>
          <Link href="/portfolio/following" className="text-[12px] text-sky-400 underline-offset-2 hover:underline" onClick={() => setOpen(false)} data-testid="link-followed-portfolio">
            See what they are doing
          </Link>
        </div>
        <p className="text-[12px] text-muted-foreground">Positions opened and closed, by amount held.</p>
        <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto pr-1">
          {events.slice(0, 40).map((e) => {
            const isNew = !seen.has(e.id);
            const up = e.kind === "opened";
            return (
              <li key={e.id} className={`flex items-center gap-2 rounded px-1.5 py-1 text-xs ${isNew ? "bg-sky-500/10" : ""}`} data-testid={`followed-event-${e.id}`}>
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${up ? "bg-sky-500/15 text-sky-400" : "bg-orange-500/15 text-orange-400"}`}>
                  {up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    <span className="font-semibold"><SymbolIcon symbol={e.symbol} size={13} />{e.symbol}</span> <span className="text-muted-foreground">{up ? "opened" : "closed"}</span>
                    {e.valueUsd != null && <span className="font-mono text-muted-foreground"> · {up ? "" : "was "}{fmtAmount(e.valueUsd, 0)}</span>}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {NAMES[e.portfolio]} · {day(e.date)}
                  </span>
                </span>
                {isNew && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" aria-label="new" />}
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-[12px]">
          {perm === "default" && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={allow} data-testid="button-followed-allow">
              Turn on desktop notifications
            </Button>
          )}
          {perm === "granted" && <span className="text-muted-foreground">Desktop notifications are on while a tab is open.</span>}
          {perm === "denied" && <span className="text-muted-foreground">Desktop notifications are blocked in this browser.</span>}
          {unseen.length > 0 && (
            <Button size="sm" variant="ghost" className="ml-auto h-7 px-2 text-[12px]" onClick={markAll} data-testid="button-followed-read">
              Mark all read
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
