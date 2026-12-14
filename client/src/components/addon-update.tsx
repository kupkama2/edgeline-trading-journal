/**
 * A newer Trade Ticket add-on than the one on this page: a small card, bottom left, with the download. Unpacked
 * add-ons do not update themselves; this says when there is one and hands over the file. Dismissed per version.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useOwnitBridge } from "@/lib/ownit-bridge";

const KEY = "edgeline.addon.dismissed";

/** Whether version a is newer than b ("0.19.0" > "0.18.0"). */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

export default function AddonUpdate() {
  const bridge = useOwnitBridge();
  const { data } = useQuery<{ version: string | null }>({ queryKey: ["/api/call-sheet/addon"], enabled: !!bridge, staleTime: 30 * 60_000, retry: false });
  const [gone, setGone] = useState(() => {
    try {
      return localStorage.getItem(KEY) ?? "";
    } catch {
      return "";
    }
  });
  const latest = data?.version ?? null;
  if (!bridge || !latest || !newer(latest, bridge.version) || gone === latest) return null;
  const dismiss = () => {
    setGone(latest);
    try {
      localStorage.setItem(KEY, latest);
    } catch {
      /* not kept */
    }
  };
  return (
    <div className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-[12px] shadow-lg" data-testid="card-addon-update">
      <span className="font-mono text-muted-foreground">
        Add-on {bridge.version} → {latest}
      </span>
      <a href="/api/call-sheet/addon.zip" className="font-medium text-primary hover:underline" title="Unzip over the add-on's folder, then press reload on chrome://extensions" data-testid="link-addon-download">
        Download
      </a>
      <button type="button" onClick={dismiss} className="text-muted-foreground hover:text-foreground" aria-label="Dismiss" data-testid="button-addon-dismiss">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
