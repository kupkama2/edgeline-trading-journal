# Discord intake review

## Release order

1. Deploy the app with CALL_SHEET_DRAIN unset. Leave the existing model settings alone. The Call Sheet owner can open **Intake health**. Viewing the report makes no paid requests. The server needs its existing Anthropic key to run a comparison. CALL_SHEET_PARSE=off disables comparison too.
2. **Compare next** sends up to ten saved posts to Opus 5.5, one request at a time and never retried, including up to four images per post. A post that fails is skipped and the rest go on. The server limits replay to 100 attempts per UTC day per process. Restarts clear this counter and separate replicas have separate counters. The browser stops scheduling work when you leave, fold the report or press Stop. The current request can finish. Reloading resets the review and can incur duplicate charges.
3. Grade both readings against the original. Check noise as well as trade candidates. Look for invented entries, wrong sides, conditional vs immediate entries, missed exits, stop changes and target changes. Use Unclear if an image or necessary context is missing. Keep a separate tally of material errors before proposing any automation change.
4. To evaluate queue timing separately, set CALL_SHEET_DRAIN=on on a single worker. Revert by unsetting it. The model chain is unchanged. The updated browser userscript must be installed separately for faster delivery. It still requires open, signed-in Discord tabs. The existing timer retries queued work if a send fails.

## How to read the results

The report covers Discord posts dated in the last 24 hours. Delivery measures posting to receipt. Completion includes queueing and extends to the last successful read. Existing records lack completion and token data. Estimates use [global standard rates](https://platform.claude.com/docs/en/about-claude/pricing) for supported models, without discounts or surcharges. Estimates exclude replay failures and usage absent from stored responses.

Replay samples the latest 100 eligible posts within seven days, including noise. Explicitly edited posts and missing trade or call readings are excluded. Posts the hourly task archived count too, unless they had pictures that were not kept: their baseline is what the task saved from them, and Intake health's times include its hourly wait. The baseline is the saved production reading, which may come from different parser versions. Opus gets up to eight earlier same-coach messages received before posting and up to two matching Trading Brain excerpts last updated by then. Missing historical lesson versions, expired Discord images, changes in mapping and richer embeds can all affect comparisons. No current open positions or later prices are supplied.

Differences are field comparisons in source order. Two lists with different ordering can disagree. Free text is for manual review. Counts of correct readings only include graded rows. This sample cannot establish accuracy for all coaches. Replay results and grades stay in the current page. No replay endpoint writes calls, trades, orders or settings. `CALL_SHEET_DIRECT_OPUS` and `CALL_SHEET_MANAGEMENT_FIRST` change live reading and stay unset.
