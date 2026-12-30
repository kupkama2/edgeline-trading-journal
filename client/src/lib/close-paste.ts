import { useEffect, useRef, useState } from "react";
import { fileToDownscaledDataUrl, parseScreenshot } from "@/lib/data";
import { normalizeCloseCard, type CloseCard } from "@shared/close-card";
import type { TradeWithTags } from "@shared/schema";

// A journal panel stays mounted when another trade opens above it. Both
// listeners (archive and OCR) must agree which trade owns the gesture.
export type PasteSurface = "panel" | "dialog";

const dialogSelector = '[role="dialog"],[role="alertdialog"]';
// The chat sits beside the page rather than over it: the trade behind it still takes a paste made outside the chat.
const docked = '[data-testid="chat-dock"]';
function visibleDialog(el: Element) {
  // The chat and some popovers stay mounted after dismissal. A nested
  // dialog can also hide the previous sheet through an ancestor.
  return !el.closest('[aria-hidden="true"],[hidden],[inert],[data-state="closed"]')
    && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
}

export function ownsTradePaste(surface: PasteSurface, target: EventTarget | null) {
  const dialog = (target instanceof Element ? target : document.activeElement)?.closest(dialogSelector);
  if (dialog) return surface === "dialog" && dialog.matches("[data-trade-sheet]") && visibleDialog(dialog);
  return surface === "panel" && !Array.from(document.querySelectorAll(dialogSelector)).some((el) => !el.matches(docked) && visibleDialog(el));
}

export function useCloseCardPaste({
  trade,
  enabled,
  surface,
  onCard,
  onError,
}: {
  trade: TradeWithTags | null;
  enabled: boolean;
  surface: PasteSurface;
  onCard: (card: CloseCard) => void;
  onError?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  // The handler is installed once per enablement, so it must not close over a
  // stale trade: an editor left open while the row refetches would send the
  // model context from a minute ago.
  const live = useRef({ trade, onCard, onError });
  live.current = { trade, onCard, onError };

  useEffect(() => {
    setBusy(false);
    if (!enabled) return;
    let active = true;
    const current = (id: number) => active && live.current.trade?.id === id;

    async function read(file: File) {
      const { trade: t, onCard: hit, onError: fail } = live.current;
      if (!t) return;
      setBusy(true);
      try {
        const dataUrl = await fileToDownscaledDataUrl(file);
        const raw = await parseScreenshot(dataUrl, "close", {
          symbol: t.symbol,
          direction: t.direction,
          entryPrice: t.entryPrice,
        });
        if (current(t.id)) hit(normalizeCloseCard(raw));
      } catch (err: any) {
        if (current(t.id)) fail?.(String(err?.message ?? err).slice(0, 160));
      } finally {
        if (current(t.id)) setBusy(false);
      }
    }

    function onPaste(e: ClipboardEvent) {
      if (!ownsTradePaste(surface, e.target)) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (!items[i].type.startsWith("image/")) continue;
        const file = items[i].getAsFile();
        if (!file) return;
        e.preventDefault();
        void read(file);
        return;
      }
    }

    window.addEventListener("paste", onPaste);
    return () => {
      active = false;
      window.removeEventListener("paste", onPaste);
    };
  }, [enabled, surface, trade?.id]);

  return { busy };
}
