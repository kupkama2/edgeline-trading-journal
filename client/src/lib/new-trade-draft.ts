/**
 * A trade being typed into the entry card, kept until it is saved.
 *
 * The editor of an existing trade has had this for a while (lib/trade-draft);
 * the entry card had not, and it is the one more often left half-done: a
 * symbol and an entry typed, then a look at the screener for the level the
 * stop belongs under. Scoped to the signed-in account like every other
 * draft, and read leniently: a draft that no longer parses is no draft.
 */
import { store } from "@/lib/scoped-storage";
import { gateRecordSchema, type GateRecord } from "@shared/gate";
import type { EntryType } from "@shared/entry-type";

const KEY = "edgeline.new-trade.draft";
/** A draft older than this is a trade that was never taken, not one being logged. */
const KEEP_MS = 12 * 60 * 60_000;

export interface NewTradeDraft {
  form: Record<string, string>;
  lifecycle: "pending" | "open" | "closed";
  sizeUnit: "base" | "quote";
  extraTps: string[];
  source: string;
  entryType: EntryType | null;
  styleId: number | null;
  directionPicked: boolean;
  exitPrice: string;
  exitReason: string | null;
  closeNote: string;
  gate: GateRecord | null;
}

const text = (x: unknown) => (x == null ? "" : String(x));

export function readNewTradeDraft(): NewTradeDraft | null {
  try {
    const raw = store.get(KEY);
    if (!raw) return null;
    const { at, draft: d } = JSON.parse(raw) as { at: number; draft: Record<string, any> };
    if (!d || typeof d !== "object" || !(Date.now() - Number(at) < KEEP_MS)) {
      store.remove(KEY);
      return null;
    }
    const f = (d.form ?? {}) as Record<string, unknown>;
    const gate = gateRecordSchema.safeParse(d.gate);
    return {
      form: {
        symbol: text(f.symbol),
        direction: f.direction === "short" ? "short" : "long",
        size: text(f.size),
        entryPrice: text(f.entryPrice),
        initialStop: text(f.initialStop),
        initialTarget: text(f.initialTarget),
        ...(text(f.entryTime) ? { entryTime: text(f.entryTime) } : {}),
        notes: text(f.notes),
        rationale: text(f.rationale),
      },
      lifecycle: d.lifecycle === "pending" || d.lifecycle === "closed" ? d.lifecycle : "open",
      sizeUnit: d.sizeUnit === "quote" ? "quote" : "base",
      extraTps: Array.isArray(d.extraTps) ? d.extraTps.map(text).slice(0, 8) : [],
      source: text(d.source),
      entryType: d.entryType === "limit" || d.entryType === "market" ? d.entryType : null,
      styleId: typeof d.styleId === "number" ? d.styleId : null,
      directionPicked: d.directionPicked === true,
      exitPrice: text(d.exitPrice),
      exitReason: typeof d.exitReason === "string" ? d.exitReason : null,
      closeNote: text(d.closeNote),
      gate: gate.success ? gate.data : null,
    };
  } catch {
    return null;
  }
}

/** The draft as JSON, or null for none: an empty form leaves nothing behind. */
export function writeNewTradeDraft(json: string | null): void {
  try {
    if (json == null) {
      store.remove(KEY);
      return;
    }
    const draft = JSON.parse(json);
    /*
     * Dated by the last change to it, not the last time it was looked at.
     * The card writes back what it has just restored, and a fresh stamp each
     * time meant a draft never aged: opened daily, it came back for good,
     * with its old entry time and its gate already answered.
     */
    const raw = store.get(KEY);
    const had = raw ? (JSON.parse(raw) as { at?: number; draft?: unknown }) : null;
    const same = had && typeof had.at === "number" && JSON.stringify(had.draft) === JSON.stringify(draft);
    store.set(KEY, JSON.stringify({ at: same ? had!.at : Date.now(), draft }));
  } catch {
    /* nothing to keep it in */
  }
}
