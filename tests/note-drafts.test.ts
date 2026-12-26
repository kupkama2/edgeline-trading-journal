import { afterEach, expect, it } from "vitest";
import { noteOnLists } from "../client/src/lib/data";
import { queryClient } from "../client/src/lib/queryClient";
import { draftOf, draftSaved, dropDraft, keepDraft } from "../client/src/lib/note-drafts";

afterEach(() => dropDraft(1));

it("gives a closed row its unsaved note back", () => {
  keepDraft(1, "chased it", "");
  expect(draftOf(1, "")).toBe("chased it");
  expect(draftOf(2, "")).toBeUndefined();
});
it("is gone once saved, though the row went away before the answer", () => {
  keepDraft(1, "chased it ", "");
  draftSaved(1, "chased it", "chased it");
  expect(draftOf(1, "chased it")).toBeUndefined();
  expect(draftOf(1, "")).toBeUndefined();
});
it("keeps what was typed while the save was on its way", () => {
  keepDraft(1, "chased it, again", "");
  draftSaved(1, "chased it", "chased it");
  expect(draftOf(1, "chased it")).toBe("chased it, again");
});
it("never comes back over a note written elsewhere since", () => {
  keepDraft(1, "old words", "first");
  expect(draftOf(1, "newer note")).toBeUndefined();
  expect(draftOf(1, "first")).toBeUndefined();
});
it("does not become the newer one when the note changes while it is typed", () => {
  keepDraft(1, "old", "first");
  keepDraft(1, "old words", "newer note");
  expect(draftOf(1, "newer note")).toBeUndefined();
});
it("puts a saved note on the page's list at once, so words typed right after it start from that note", () => {
  const key = ["/api/trades"];
  queryClient.setQueryData(key, [{ id: 1, notes: null }, { id: 2, notes: "other" }]);
  noteOnLists(1, "abc");
  const list = queryClient.getQueryData<{ id: number; notes: string | null }[]>(key)!;
  expect(list).toEqual([{ id: 1, notes: "abc" }, { id: 2, notes: "other" }]);
  keepDraft(1, "abc def", list[0].notes!);
  expect(draftOf(1, "abc")).toBe("abc def");
  // Cleared elsewhere later: the draft is older than that.
  expect(draftOf(1, "")).toBeUndefined();
  queryClient.removeQueries({ queryKey: key });
});
