# Working on Edgeline

## Before starting a task

- Check for a relevant skill or connector first. Look at the skills and
  connector tools available in the session (search the deferred tools too)
  before saying something cannot be done or doing it by hand. Render
  (deploys, logs, environment variables) and Neon (the database) have
  connectors; when one that would help is missing, say so and ask the owner
  to connect it rather than working around it.
- Run the tests with `npm run test:db` (add file names to run a few). It starts
  its own empty Postgres; plain `npm test` without a `DATABASE_URL` skips every
  test that needs one, and those then fail first on GitHub.
- Run the whole suite before committing a code change (under a minute), not
  only the change's own tests: some tests read all the source, such as the one
  that money goes through `fmtAmount`. Skipped files are not a pass, and a red
  test is not "the environment" until you have shown why.

## Pull request handoff

For every pull request you open or update, read
[the PR template](.github/pull_request_template.md) and fill all six sections
in the PR description, including when using the CLI or an API. Write for a
reviewer who cannot see the conversation. Keep simple changes brief and
explain any section that does not apply.

Keep the description current as the diff, risks, checks or merge order change.
Preserve other contributors' context. Before handing off, verify the published
description against the latest diff and flag anything still unverified.

## Design: less is more

The owner's standing rules for every screen:

- **The chart is the main source of information.** Prices that are drawn on
  a chart (entry, stop, target, levels) are not repeated in big tiles beside
  it.
- **A number, not a sentence.** "+5.2R", not "Above entry · in favour ·
  +5.2R". No redundant words, no explanations of what is obvious.
- **One line per item in a list**: who, what, which way, the one figure that
  matters. No notes, no badges that restate the figure.
- **Keep trade details inline in V5.** Clicking a trade or waiting setup
  expands the chart directly below its row. Clicking again collapses it.
  Keep actions below the chart and reserve navigation for explicit links.
  Other list items open their own page with settings and actions there.
- **Design, not decoration.** Give lists visual structure (alignment, a
  small bar or marker) instead of more text.
- **Colour has one meaning each**: green/red for up/down and money, orange
  for coach levels, purple for two-sided, blue for buttons and links.
  Plain icons in navigation. No extra accents.
- **The daily bias strip** uses the candles' own colours: light for a bullish
  day, blue for bearish, grey for two-sided.
- **Hover says what it is.** A level or mark on a chart names itself and its
  source on hover, with an eye to hide it; what is hidden is listed on the
  chart. Indicators are plain icons that explain themselves on hover.
- **Levels on a chart**: one coach's levels are coloured by kind (boxes
  orange, value-area levels sky, higher-timeframe levels yellow, the rest
  grey) and fade the farther they are from price; the faintest lose their
  label. A box the coach drew on his chart (`chartBox` with two prices) is
  filled magenta, as on the owner's TradingView. A price that was inferred,
  not given by the coach, is dashed.

## Waiting

- Do not sit in a `sleep` loop for GitHub checks. After a push, subscribe to the
  pull request's activity, or run one wait in the background, and carry on with
  the next thing. One wait per commit, never two.
- A wait ends at the first failed check, not when every check is done.
- Independent checks (types, tests, build) go in one command side by side. When
  several agents share the machine, only one measures speed at a time.

## Chart design

Show information when it becomes relevant. If the chart already communicates it clearly, don't repeat it. If the trader needs to act on it, make the action available where they're looking.
