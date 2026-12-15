import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Logo } from "@/components/shell";
import { forgetKeptQueries } from "@/lib/kept-queries";
import { trialAddress, shortWallet } from "@shared/trial";

/** What the trial's status route answers (server/trial.ts). */
export interface TrialStatus {
  wallet: string;
  until: string | null;
  state: "queued" | "running" | "done" | "failed";
  ahead: number;
  trades: number | null;
  error: string | null;
  limit: number;
  /** Read before: the journal has trades even while a new read waits or fails. */
  synced: boolean;
}

/** The start page's one field: a Hyperliquid address in, a journal out. */
export function TrialForm({ trades, days }: { trades: number; days: number }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const address = trialAddress(value);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!address) return setError("0x and 40 hex characters.");
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/trial", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
      forgetKeptQueries();
      window.location.assign("/");
    } catch (err: any) {
      setError(String(err?.message ?? err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2" data-testid="form-trial">
      <label htmlFor="trial-address" className="block text-[12px] font-semibold">
        Try it on your Hyperliquid wallet
      </label>
      <div className="flex gap-2">
        <Input
          id="trial-address"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="0x…"
          spellCheck={false}
          autoComplete="off"
          className="h-10 font-mono text-xs"
          aria-invalid={value.trim() !== "" && !address}
          data-testid="input-trial-address"
        />
        <Button type="submit" className="h-10 shrink-0 text-xs font-semibold" disabled={busy || !address} data-testid="button-trial">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Open"}
        </Button>
      </div>
      {error && (
        <p className="text-[12px] text-destructive" data-testid="text-trial-error">
          {error}
        </p>
      )}
      <ul className="space-y-0.5 text-[11px] leading-snug text-muted-foreground" data-testid="list-trial-limits">
        <li>The address only: no key, no sign-up. Read-only.</li>
        <li>Your latest {trades} trades, from the venue&apos;s recent history: its last 2,000 fills and 2,000 orders.</li>
        <li>No notes or setups. A trade without a placed stop has no R.</li>
        <li>Deleted after {days} days unless you sign up.</li>
      </ul>
    </form>
  );
}

/** While the wallet is read: where it stands in line. Renders the journal once it is in. */
export function TrialWait({ children }: { children: React.ReactNode }) {
  const status = useQuery<TrialStatus>({
    queryKey: ["/api/trial/status"],
    refetchInterval: (q) => (q.state.data && (q.state.data.state === "done" || q.state.data.state === "failed") ? false : 1500),
  });
  const s = status.data;
  const qc = useQueryClient();
  const seenWaiting = useRef(false);
  if (s && s.state !== "done") seenWaiting.current = true;
  // Anything asked while the wallet was being read was answered with an empty journal: asked again now it is in.
  useEffect(() => {
    if (s?.state === "done" && seenWaiting.current) {
      seenWaiting.current = false;
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "/api/trial/status" });
    }
  }, [s?.state, qc]);
  // Read before: the journal is there to see while a new read waits, and stays if it fails.
  if (s && (s.state === "done" || s.synced)) return <>{children}</>;
  const leave = () => (forgetKeptQueries(), void fetch("/api/logout", { method: "POST", credentials: "include" }).then(() => window.location.assign("/")));
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-3 text-center" data-testid="trial-wait">
        <Logo className="mx-auto h-6 w-6 text-primary" />
        {s?.state === "failed" || (!s && status.isError) ? (
          <>
            <p className="text-sm">{s?.error ?? "The server could not be reached. Try again in a minute."}</p>
            <Button variant="outline" className="h-9 text-xs" onClick={leave}>
              Back
            </Button>
          </>
        ) : (
          <>
            <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
            <p className="font-mono text-xs text-muted-foreground">{s ? shortWallet(s.wallet) : ""}</p>
            <p className="text-sm tabular-nums" data-testid="text-trial-state">
              {!s || s.state === "running" ? "Reading" : s.ahead > 0 ? `${s.ahead} ahead` : "Next"}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** Above every page of a trial journal: whose it is, until when, and the way to keep it. */
export function GuestBanner({ wallet, until }: { wallet: string; until: string | null }) {
  const day = until ? new Date(until).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
  return (
    <div className="border-b border-sky-500/30 bg-sky-500/10 px-4 py-1.5 text-center text-[12px] text-sky-300" data-testid="guest-banner">
      <span className="font-mono">{shortWallet(wallet)}</span> · read-only{day ? ` · deleted ${day}` : ""} ·{" "}
      <a href="/api/auth/google" className="font-semibold underline underline-offset-2 hover:text-sky-200" data-testid="guest-signup">
        Sign up to keep it
      </a>
    </div>
  );
}
