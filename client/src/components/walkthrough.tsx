import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/lib/layout";
import { TOUR_STEPS, asksForTour, countLabel, cutout, isLast, move, placeCaption, resume, skip, tourMemory, withoutTourFlag, type Box, type Dir } from "@/lib/walkthrough";

const START = "edgeline:tour";
/** How long a stop's element is waited for before the stop is passed over. */
const WAIT_MS = 4000;

const memory = tourMemory(() => (typeof localStorage === "undefined" ? null : localStorage));

/** Open the walkthrough from anywhere in the app. */
export const startTour = (): void => void window.dispatchEvent(new Event(START));

const calm = (): boolean => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

const same = (a: Box | null, b: Box | null): boolean => (!a || !b ? a === b : a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

/**
 * The walkthrough's overlay: the page dims, one element stays lit, and a small
 * card beside it says what it is. Mounted once, for a demo visitor.
 */
export function Walkthrough() {
  const steps = TOUR_STEPS;
  const [, navigate] = useLocation();
  const { version } = useLayout();
  const [index, setIndex] = useState<number | null>(null);
  const [hole, setHole] = useState<Box | null>(null);
  const [cardAt, setCardAt] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const dir = useRef<Dir>(1);
  const missing = useRef(new Set<number>());

  const open = useCallback((at: number) => {
    missing.current = new Set();
    dir.current = 1;
    setHole(null);
    setIndex(at);
  }, []);
  const close = useCallback(() => {
    memory.markSeen();
    setIndex(null);
    setHole(null);
  }, []);
  const go = useCallback(
    (d: Dir) =>
      setIndex((i) => {
        if (i == null) return i;
        dir.current = d;
        if (d === 1 && isLast(i, steps.length)) {
          // Finished: the next time it starts from the top.
          memory.markSeen();
          memory.setAt(null);
          return null;
        }
        return move(i, d, steps.length);
      }),
    [steps.length],
  );

  // Asked for by the address (/demo?tour=1 lands here with the flag), once per browser; or by the Tour item, any time.
  useEffect(() => {
    if (asksForTour(window.location.search)) {
      try {
        window.history.replaceState(window.history.state, "", withoutTourFlag(window.location.pathname, window.location.search, window.location.hash));
      } catch {
        /* the flag stays; it is not acted on twice */
      }
      // Asked for by its link: it starts, seen before or not.
      open(resume(steps, memory.at()));
    }
    const onStart = () => open(resume(steps, memory.at()));
    window.addEventListener(START, onStart);
    return () => window.removeEventListener(START, onStart);
  }, [open, steps]);

  const step = index == null ? null : steps[index];

  // Go to the stop's page, wait for its element, bring it into view, and keep the lit area on it while the page moves.
  useEffect(() => {
    if (!step || index == null) return;
    memory.setAt(step.id);
    // Home is the journal under one layout and the Today page under the other; the journal has its own address in both.
    navigate(step.route === "/" && version === "v3" ? "/journal" : step.route);
    const started = Date.now();
    let found: Element | null = null;
    let opened = false;
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const el = document.querySelector(`[data-tour="${step.target}"]`);
      if (!el) {
        found = null;
        if (Date.now() - started > WAIT_MS) {
          missing.current.add(index);
          const to = skip(index, dir.current, steps.length, missing.current);
          if (to == null) close();
          else setIndex(to);
        }
        return;
      }
      // A section folded away is opened, once: its name alone shows nothing.
      if (!opened && el.getAttribute("data-open") === "0") {
        opened = true;
        el.querySelector("button")?.click();
        return;
      }
      if (el !== found) {
        found = el;
        // Under the pinned header, and in the middle when it is small enough to have one.
        const tall = el.getBoundingClientRect().height > window.innerHeight * 0.6;
        (el as HTMLElement).style.scrollMarginTop = "88px";
        el.scrollIntoView({ block: tall ? "start" : "center", behavior: calm() ? "auto" : "smooth" });
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      const next = cutout({ top: r.top, left: r.left, width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
      setHole((was) => (same(was, next) ? was : next));
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [step, index, version, navigate, close, steps.length]);

  // The card beside the lit area, wherever there is room for it.
  useLayoutEffect(() => {
    if (!hole || !card.current) return setCardAt(null);
    const c = card.current.getBoundingClientRect();
    const at = placeCaption(hole, { width: c.width, height: c.height }, { width: window.innerWidth, height: window.innerHeight });
    setCardAt((was) => (was && was.top === at.top && was.left === at.left ? was : { top: at.top, left: at.left }));
  }, [hole, index]);

  // Arrows move, Escape closes; typing in a field is left alone.
  useEffect(() => {
    if (index == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement && /^(input|textarea|select)$/i.test(e.target.tagName)) return;
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (e.key !== "Escape" && !d) return;
      e.preventDefault();
      e.stopPropagation();
      if (d) go(d);
      else close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, go, close]);

  useEffect(() => {
    if (index != null && cardAt) nextButton.current?.focus({ preventScroll: true });
  }, [index, cardAt != null]);

  if (!step || index == null) return null;
  const glide = "motion-safe:transition-all motion-safe:duration-200";
  return createPortal(
    <div className="fixed inset-0 z-[100]" data-testid="walkthrough">
      {/* Takes every click, so nothing under the dim layer is pressed by accident. */}
      <div className="absolute inset-0" data-testid="walkthrough-dim" />
      {/* The dim layer is the lit area's own shadow: one box, with the page dark all round it. */}
      <div
        className={`pointer-events-none absolute rounded-lg ${glide}`}
        style={{ ...(hole ?? { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 0, height: 0 }), boxShadow: "0 0 0 200vmax rgb(0 0 0 / 0.62)" }}
        data-testid="walkthrough-hole"
      />
      <div
        ref={card}
        role="dialog"
        aria-label={`Tour: ${step.title}`}
        className={`absolute w-[min(20rem,calc(100vw-1rem))] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg ${cardAt ? glide : "invisible"}`}
        style={cardAt ?? { top: 8, left: 8 }}
        data-testid="walkthrough-card"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight">{step.title}</h2>
          <button type="button" onClick={close} aria-label="Close the tour" title="Close" className="-mr-1 -mt-1 rounded p-1 text-muted-foreground hover:text-foreground" data-testid="walkthrough-close">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{step.text}</p>
        <div className="mt-3 flex items-center gap-2">
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground" data-testid="walkthrough-count">
            {countLabel(index, steps.length)}
          </span>
          <Button size="sm" variant="ghost" className="ml-auto" disabled={index === 0} onClick={() => go(-1)} data-testid="walkthrough-back">
            Back
          </Button>
          <Button ref={nextButton} size="sm" onClick={() => go(1)} data-testid="walkthrough-next">
            {isLast(index, steps.length) ? "Done" : "Next"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
