import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ownsTradePaste, type PasteSurface } from "@/lib/close-paste";
import { ConfirmButton } from "@/components/confirm-button";
import { failed } from "@/lib/report";
import { useToast } from "@/hooks/use-toast";
import { Camera, Loader2, Trash2 } from "lucide-react";
import {
  archiveDataUrl,
  fileToDownscaledDataUrl,
  useAddTradeImage,
  useDeleteTradeImage,
  useTradeImages,
} from "@/lib/data";

/**
 * The visual record of a trade: screenshots kept for review, not parsing.
 *
 * Images live in their own table and arrive only when this gallery mounts —
 * the trade list never carries them. Attach by drop, file pick, or Ctrl+V
 * while the detail dialog is open; none of it calls a model, because the
 * point here is memory, not extraction.
 */

const KIND_LABELS: Record<string, string> = {
  setup: "Setup",
  outcome: "Outcome",
  other: "",
};

export function TradeImageGallery({ tradeId, surface }: { tradeId: number; surface: PasteSurface }) {
  const { data: images = [], isLoading } = useTradeImages(tradeId);
  const add = useAddTradeImage();
  const del = useDeleteTradeImage();
  const { toast } = useToast();
  const [lightbox, setLightbox] = useState<number | null>(null);

  async function attach(file: File) {
    try {
      // Archival quality, not parse quality — this copy is kept forever.
      const data = await archiveDataUrl(await fileToDownscaledDataUrl(file));
      await add.mutateAsync({ tradeId, kind: "other", data });
    } catch (err: any) {
      toast({
        title: "Couldn't attach that image",
        description: String(err?.message ?? err).slice(0, 160),
        variant: "destructive",
      });
    }
  }

  // Ctrl+V while the dialog is open attaches to this trade. Image items only;
  // pasted text keeps going wherever the caret is.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (!ownsTradePaste(surface, e.target)) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const f = items[i].getAsFile();
          if (f) {
            e.preventDefault();
            attach(f);
          }
          return;
        }
      }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeId, surface]);

  const shown = lightbox != null ? images.find((i) => i.id === lightbox) : null;

  return (
    <div>
      <p className="mb-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
        Screenshots
      </p>

      {isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {images.map((img) => (
            <div key={img.id} className="group relative">
              <button
                type="button"
                onClick={() => setLightbox(img.id)}
                className="block w-full overflow-hidden rounded-md border border-border/70 bg-black/30"
                data-testid={`thumb-image-${img.id}`}
              >
                <img
                  src={img.data}
                  alt={KIND_LABELS[img.kind] || "Trade screenshot"}
                  className="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                />
              </button>
              {KIND_LABELS[img.kind] && (
                <span className="absolute left-1 top-1 rounded bg-background/80 px-1 py-0.5 text-[11px] text-muted-foreground">
                  {KIND_LABELS[img.kind]}
                </span>
              )}
              <ConfirmButton
                onConfirm={() => del.mutate({ id: img.id, tradeId }, { onError: failed("Delete screenshot") })}
                disabled={del.isPending}
                label="Delete screenshot"
                ask="Delete?"
                className="!absolute right-1 top-1 bg-background/90 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:data-[armed=true]:opacity-100"
                testId={`button-delete-image-${img.id}`}
              >
                <Trash2 className="h-3 w-3" />
              </ConfirmButton>
            </div>
          ))}

          {/* Attach tile: drop, click, or Ctrl+V anywhere in the dialog. */}
          <label
            className="relative flex aspect-video cursor-pointer focus-within:ring-2 focus-within:ring-ring flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border text-muted-foreground transition-colors hover:border-primary/50"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f?.type.startsWith("image/")) attach(f);
            }}
            data-testid="label-attach-image"
          >
            {add.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            <span className="px-1 text-center text-[11px] leading-tight">
              drop · click · Ctrl+V
            </span>
            <input
              type="file"
              accept="image/*"
              aria-label="Attach screenshot"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) attach(f);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}

      {/* Lightbox: the reason to keep screenshots at all is looking at them. */}
      <Dialog open={!!shown} onOpenChange={(open) => { if (!open) setLightbox(null); }}>
        {shown && (
          <DialogContent className="max-w-[96vw] grid-cols-1 p-2 pt-12" data-testid="lightbox" aria-describedby={undefined}>
            <DialogTitle className="sr-only">{KIND_LABELS[shown.kind] || "Trade"} screenshot</DialogTitle>
            <img
              src={shown.data}
              alt={KIND_LABELS[shown.kind] || "Trade screenshot"}
              className="mx-auto max-h-[calc(96dvh-4rem)] rounded-md object-contain"
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
