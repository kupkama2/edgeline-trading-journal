import { createContext, useContext, useEffect, useState } from "react";
import { store } from "@/lib/scoped-storage";

/**
 * Which design the journal wears.
 *
 * Four layouts over one set of data. V5 keeps one toolbar and puts the journal beside the chart on wide screens.
 * V4 is V3 with the sidebar kept down the left and the score on top.
 * Two came first: V2 is the quiet journal under a header
 * of tabs. V3 is the same pages under a sidebar, with a Today page for home:
 * what is open and at risk, the day's plan and events, and the score, at a
 * glance. No data is shaped differently between them, only drawn and
 * arranged differently, so the switch costs nothing.
 *
 * V1, the original with every figure on the row, is retired: a browser that
 * had chosen it gets V2.
 */
export type LayoutVersion = "v2" | "v3" | "v4" | "v5";

const KEY = "edgeline.layout";

/** The quiet one, unless this browser has said otherwise. */
const DEFAULT: LayoutVersion = "v2";

function stored(): LayoutVersion {
  const v = store.get(KEY);
  return v === "v3" || v === "v4" || v === "v5" ? v : DEFAULT;
}

const Ctx = createContext<{
  version: LayoutVersion;
  setVersion: (v: LayoutVersion) => void;
}>({ version: DEFAULT, setVersion: () => {} });

export const useLayout = () => useContext(Ctx);

export function LayoutProvider({ children }: { children: React.ReactNode }) {
  const [version, setVersion] = useState<LayoutVersion>(stored);

  useEffect(() => {
    store.set(KEY, version);
  }, [version]);

  return <Ctx.Provider value={{ version, setVersion }}>{children}</Ctx.Provider>;
}
