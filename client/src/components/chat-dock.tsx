import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { ThinkingDots } from "@/components/thinking-dots";
import { usePublicMode } from "@/lib/public-mode";

// The panel brings the charts with it; it is fetched the first time the window is opened.
const ChatPanel = lazy(() => import("@/components/chat-panel"));

const OPEN_KEY = "edgeline.chat.open";

/**
 * The chat, as a window in the bottom right corner of every page: a button
 * that opens it, and a window that folds back into the button. Once opened
 * it stays mounted, folded or not, so the conversation and a half-written
 * answer survive a change of tab. Not drawn in public mode: the answers
 * quote positions and results.
 */
export function ChatDock() {
  const { isPublic } = usePublicMode();
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  // Mounted from the first opening on.
  const [used, setUsed] = useState(open);
  const [busy, setBusy] = useState(false);
  const show = useCallback((next: boolean) => {
    setOpen(next);
    if (next) setUsed(true);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* fine */
    }
  }, []);
  // Escape folds it, from anywhere inside it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && show(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, show]);
  /*
   * A click anywhere outside the window folds it, as a popover does. What the chat opened itself (a menu, its
   * notes, a confirm) lives in a portal outside the window and does not count as outside.
   */
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || !t.isConnected || box.current?.contains(t)) return;
      if (t.closest("[data-radix-popper-content-wrapper], [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-sonner-toaster], [data-radix-toast-viewport], [data-testid=chat-open]")) return;
      show(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, show]);
  if (isPublic) return null;
  return (
    <>
      {used && (
        <div
          ref={box}
          className={`fixed bottom-3 right-3 z-50 flex h-[min(640px,calc(100dvh-5rem))] w-[min(440px,calc(100vw-1.5rem))] origin-bottom-right flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl transition-[opacity,transform,visibility] duration-200 ease-out motion-reduce:transition-none ${
            open ? "visible translate-y-0 scale-100 opacity-100" : "pointer-events-none invisible translate-y-2 scale-95 opacity-0"
          }`}
          role="dialog"
          aria-label="Chat"
          aria-hidden={!open}
          data-testid="chat-dock"
        >
          <Suspense fallback={<p className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Loading the chat…</p>}>
            <ChatPanel onFold={() => show(false)} onBusy={setBusy} />
          </Suspense>
        </div>
      )}
      <button
        type="button"
        onClick={() => show(true)}
        className={`fixed bottom-3 right-3 z-50 flex h-11 items-center gap-2 rounded-full border bg-card px-4 text-sm font-medium shadow-lg transition-[opacity,transform,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:border-primary/50 motion-reduce:transition-none ${
          busy ? "border-primary/40" : "border-border"
        } ${open ? "pointer-events-none translate-y-2 scale-90 opacity-0" : "translate-y-0 scale-100 opacity-100"}`}
        title="Open the chat"
        tabIndex={open ? -1 : 0}
        aria-hidden={open}
        data-testid="chat-open"
      >
        {busy ? <ThinkingDots /> : <MessagesSquare className="h-4 w-4" />}
        {busy ? "Answering" : "Chat"}
      </button>
    </>
  );
}
