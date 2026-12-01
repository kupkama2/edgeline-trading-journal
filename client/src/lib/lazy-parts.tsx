import { Suspense, lazy, useEffect, useState, type ComponentProps } from "react";
import type { ImportTradesDialog as ImportTradesDialogType } from "@/components/import-trades";
import type { FillDialog as FillDialogType } from "@/components/fill-dialog";

/**
 * The parts of the journal that are opened, not landed on.
 *
 * The journal is what loads first, and it used to carry everything a click
 * could lead to: the whole trade page, its editor, the importers, the fill
 * form. None of that is on screen until asked for, and together it was
 * about a third of the first download. They arrive when wanted instead,
 * and the trade page is fetched in the background a moment after the
 * journal is up (and on the first row hovered), so opening a trade is not
 * the moment it loads.
 *
 * One loader a module, so asking twice is one request.
 */
const loadTradeView = () => import("@/pages/trade-view");
const loadTradeDialogs = () => import("@/components/trade-dialogs");
const loadImportTrades = () => import("@/components/import-trades");
const loadFillDialog = () => import("@/components/fill-dialog");

/** Fetch the trade page now, ahead of the click. A failure here is silent: the click will ask again and say. */
export function preloadTradeView(): void {
  void loadTradeView().catch(() => {});
  void loadTradeDialogs().catch(() => {});
}

export const TradeView = lazy(loadTradeView);
export const TradeBody = lazy(() => loadTradeView().then((m) => ({ default: m.TradeBody })));
export const TradeEditor = lazy(() => loadTradeDialogs().then((m) => ({ default: m.TradeEditor })));

/** A part arriving: a beat in the place it will stand, not a blank. */
export function PartFallback({ tall = false }: { tall?: boolean }) {
  return (
    <div className={`flex items-center justify-center ${tall ? "min-h-[40vh]" : "py-10"}`} data-testid="part-loading">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground" />
    </div>
  );
}

/** Once a thing has been wanted it stays mounted, so a dialog still gets to close the way it opens. */
function useWanted(wanted: boolean): boolean {
  const [ever, setEver] = useState(wanted);
  useEffect(() => {
    if (wanted) setEver(true);
  }, [wanted]);
  return ever || wanted;
}

const ImportTradesInner = lazy(() => loadImportTrades().then((m) => ({ default: m.ImportTradesDialog })));
/** The importer, loaded the first time it is opened. */
export function ImportTradesDialog(props: ComponentProps<typeof ImportTradesDialogType>) {
  if (!useWanted(props.open)) return null;
  return (
    <Suspense fallback={null}>
      <ImportTradesInner {...props} />
    </Suspense>
  );
}

const FillDialogInner = lazy(() => loadFillDialog().then((m) => ({ default: m.FillDialog })));
/** The take/add form, loaded the first time a trade asks for it. */
export function FillDialog(props: ComponentProps<typeof FillDialogType>) {
  if (!useWanted(props.trade != null)) return null;
  return (
    <Suspense fallback={null}>
      <FillDialogInner {...props} />
    </Suspense>
  );
}
