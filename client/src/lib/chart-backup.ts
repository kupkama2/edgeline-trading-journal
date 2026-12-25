/**
 * The shared chart's drawings and settings as a file: everything that page keeps in this browser, to carry to
 * another one. Nothing else in the browser is read or written.
 */
import { scopedKey } from "@/lib/scoped-storage";

const PREFIX = () => scopedKey("edgeline.");
type Kept = Pick<Storage, "length" | "key" | "getItem" | "setItem">;

export function exportChart(from: Kept = localStorage): string {
  const p = PREFIX();
  const data: Record<string, string> = {};
  for (let i = 0; i < from.length; i++) {
    const k = from.key(i);
    if (k?.startsWith(p)) data[k.slice(p.length)] = from.getItem(k) ?? "";
  }
  return JSON.stringify({ edgelineChart: 1, data });
}

/** Puts a file back over what is here. Returns how many entries, or null when it is not such a file. */
export function importChart(raw: string, to: Kept = localStorage): number | null {
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v?.edgelineChart !== 1 || !v.data || typeof v.data !== "object") return null;
  const rows = Object.entries(v.data).filter((x): x is [string, string] => typeof x[1] === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(x[0]));
  for (const [k, value] of rows) to.setItem(PREFIX() + k, value);
  return rows.length;
}
