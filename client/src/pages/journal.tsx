import { Suspense, lazy } from "react";
import { useLayout } from "@/lib/layout";
import JournalV2 from "@/pages/journal-v2";

// Only fetched under the layout that draws it.
const JournalV3 = lazy(() => import("@/pages/journal-v3"));

/**
 * The journal: the record of trades, open and closed. It is the home page
 * under the V2 layout and its own tab under V3, where Today is home.
 *
 * The record is the same in both, from the same hooks. Under V3 it is drawn
 * as a list with the selected trade underneath and one line to log with;
 * under V2 it is the journal as it has been.
 */
export default function Journal() {
  const { version } = useLayout();
  if (version !== "v3") return <JournalV2 />;
  return (
    <Suspense fallback={null}>
      <JournalV3 />
    </Suspense>
  );
}
