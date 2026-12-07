import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SessionResponse } from "@/components/login-gate";
import { useToast } from "@/hooks/use-toast";
import { sigilSaid, useSigilUpload } from "@/lib/sigil";

/** A Crypkit export by its name: the only file this claims, so every other paste and drop goes where it always did. */
const isExport = (f: File | null | undefined): f is File => !!f && /^crypkit.*\.csv$/i.test(f.name);

/**
 * The day's Sigil Core export, taken from any page: the file pasted or
 * dropped anywhere in the app is uploaded as if it had been dropped on the
 * portfolio. The owner's only; the server refuses anyone else anyway.
 */
export function SigilPaste() {
  const admin = useQuery<SessionResponse>({ queryKey: ["/api/session"] }).data?.admin === true;
  const upload = useSigilUpload();
  const { toast } = useToast();
  const busy = useRef(false);
  const take = useRef<(f: File) => void>(() => {});
  take.current = (file) => {
    if (busy.current) return;
    busy.current = true;
    upload
      .mutateAsync(file)
      .then((r) => toast({ title: "Sigil export saved", description: r.report[0] }))
      .catch((err) => toast({ title: "Sigil export not saved", description: sigilSaid(err).slice(0, 200), variant: "destructive" }))
      .finally(() => {
        busy.current = false;
      });
  };
  useEffect(() => {
    if (!admin) return;
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find(isExport);
      if (!file) return;
      e.preventDefault();
      take.current(file);
    };
    const named = (e: DragEvent) => Array.from(e.dataTransfer?.files ?? []).find(isExport);
    // The portfolio's own card is a drop target for the whole page already.
    const own = () => document.querySelector('[data-testid="sigil-upload"]') != null;
    const onOver = (e: DragEvent) => {
      if (!own() && Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      // Another drop target on the page took it, or the portfolio's card will.
      if (own() || e.defaultPrevented || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
      // A file dropped where nothing takes it would otherwise open in the tab.
      e.preventDefault();
      const file = named(e);
      if (file) take.current(file);
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [admin]);
  return null;
}
