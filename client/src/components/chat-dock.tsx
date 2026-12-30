import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { ThinkingDots } from "@/components/thinking-dots";
import { usePublicMode } from "@/lib/public-mode";
import { useFloating } from "@/components/floating-window";
import { CHAT_ASK } from "@/lib/chat-ask";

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
  // A question from the page opens it.
  useEffect(() => {
    const onAsk = () => show(true);
    window.addEventListener(CHAT_ASK, onAsk);
    return () => window.removeEventListener(CHAT_ASK, onAsk);
  }, [show]);
  /* Folds only from its header (or Escape): a click on the page behind leaves it open. */
  const box = useRef<HTMLDivElement>(null);
  const fl = useFloating("chat");
  if (isPublic) return null;
  return (
    <>
      {used && (
        <div
          ref={box}
          {...fl.card}
          className={`fixed z-50 flex ${fl.floating ? "" : "bottom-[calc(0.75rem+env(safe-area-inset-bottom))] right-3 h-[min(640px,calc(100dvh-5rem))] w-[min(440px,calc(100vw-1.5rem))]"} origin-bottom-right flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl transition-[opacity,transform,visibility] duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
            open ? "visible translate-y-0 scale-100 opacity-100" : "pointer-events-none invisible translate-y-3 scale-[0.97] opacity-0"
          }`}
          role="dialog"
          aria-label="Chat"
          aria-hidden={!open}
          data-testid="chat-dock"
        >
          <Suspense fallback={<p className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Loading the chat…</p>}>
            <ChatPanel onFold={() => show(false)} onBusy={setBusy} headExtra={fl.dockButton} />
          </Suspense>
          {fl.extras}
        </div>
      )}
      <button
        type="button"
        onClick={() => show(true)}
        className={`fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] right-3 z-50 hidden h-11 sm:flex items-center gap-2 rounded-full border bg-card px-4 text-sm font-medium shadow-lg transition-[opacity,transform,border-color] duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/50 motion-reduce:transition-none ${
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
