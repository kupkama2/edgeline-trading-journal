import JournalV2 from "@/pages/journal-v2";

/**
 * The journal: the record of trades, open and closed. It is the home page
 * under the V2 layout and its own tab under V3, where Today is home; the
 * page itself is the same in both.
 */
export default function Journal() {
  return <JournalV2 />;
}
