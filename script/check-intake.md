# Checking a historical Discord export

Keep the entire bundle outside the checkout. Run the installed checker from the repo root.

```sh
node --import tsx script/check-intake.ts /absolute/path/to/bundle
```

This is a local check. It prints counts and never contacts the app, database, Discord or a model. Exit 0 means the structural checks passed, 1 means gaps or no comparable records, 2 means the directory or manifest could not be read. Review the counts before comparing models. This tool cannot verify image legibility, the accuracy of a reading or whether a baseline really was the first one.

## Format

Use UTF-8 `events.jsonl`, one object per line, up to 64 MiB total. This example is synthetic.

```json
{"id":"msg1","coach":"alpha","kind":"original","at":"2026-01-01T10:00:00Z","receivedAt":"2026-01-01T10:00:05Z","text":"Hello","parents":[],"media":[],"missingMedia":0,"baseline":{"model":"demo","reading":{"kind":"noise"}}}
```

- Give each original, reply, edit and context event its own pseudonymous ID. Set `kind` to `original`, `reply`, `edit` or `context`. IDs and coach keys use ASCII letters, digits, underscores or hyphens, 1–100 characters.
- Use ISO timestamps with offsets for publication or revision and first receipt. List earlier same-coach event IDs in `parents`. Replies and edits require a parent. Context and edits are excluded from the comparable count.
- Put sanitized pictures under `media/`. List filenames in order, lowercase SHA-256 of each file followed by .png, .jpg or .webp, up to 5 MiB each. Count unavailable images in `missingMedia`. More than four pictures exceeds the reader limit.
- Omit `baseline` if no original reading exists. Only use the initial model response in the shape of `parsedPostSchema`. A merged call may include corrections made later. No trade link tells us nothing about the initial classification.

## Boundaries

Never submit a bundle to the live intake endpoint. The in-app paid comparison uses only eligible records already in its own inbox. The private evidence table starts at deployment and holds inputs and model attempts, including superseded attempts. It stores URLs, so separately preserve authorized historical image bytes before they expire. Consider storage and retention when operating this table. It has no automatic pruning.

Keep `CALL_SHEET_DIRECT_OPUS` and `CALL_SHEET_MANAGEMENT_FIRST` unset during review. Either flag set to `on` independently changes live processing. Direct Opus replaces the default Discord model sequence with a single multimodal request per attempt. Normal queue retry rules still apply. Management priority changes order across explicitly mapped coaches among ready posts. Neither option changes how often an external reader collects posts.

## Background comparisons

Leave `CALL_SHEET_SHADOW_FROM` unset to disable. Set it to an explicit UTC start instant with a trailing Z only after authorizing paid comparisons. The reader checks once per minute for eligible original receipts from that point within the past day. It skips requeued posts and direct Opus baselines. Direct mode turns shadow off. The comparison uses reconstructed earlier context and any available coach passages. Manually verify disagreements.

Owner replay and shadow share 100 durable slots per UTC day. Each post can be claimed once across restarts. A failure or interrupted request keeps its slot. Check the provider before any manual recovery. Receipts, results and post text remain private in database history without automatic expiry. The UI shows the last 100 completed comparisons in the recent window. Earlier comparisons made before this ledger existed cannot be detected automatically.

The publication metric runs from post time through the recorded finish of a saved call or trade, including archive verdicts when available. It cannot measure a browser paint. New native Discord trades and newly introduced native levels arriving 15 minutes or more late are ineligible for automatic entry. Finished trades pushed by another reader get this check on first creation when a Discord message id or permalink identifies the original. Existing records, unlinked imports and externally supplied levels have no inferred delay. A held setup remains visible for manual review. This check is independent of venue and market history checks.
