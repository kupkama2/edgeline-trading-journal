import { it, expect } from "vitest";
const at = "2026-03-10T00:00:00Z";

it.skipIf(!process.env.DATABASE_URL)("claims a post once across workers, manual requests, failures and UTC days", async () => {
  const {callSheetStore:store,initSchema} = await import("../server/storage");
  await initSchema();
  const day = at.slice(0,10);
  const claims = await Promise.all([store.reserveComparison("unique",day,"shadow"),store.reserveComparison("unique",day,"manual")]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  await store.finishComparison("unique",null);
  expect(await store.reserveComparison("unique","2026-03-11","manual")).toBe(false);
  expect((await store.comparisonHistory(day)).find(r=>r.post_id==="unique")?.status).toBe("failed");
  for (let n=1;n<100;n++) expect(await store.reserveComparison("budget-"+n,day,"shadow")).toBe(true);
  expect(await store.reserveComparison("over",day,"manual")).toBe(false);
});
