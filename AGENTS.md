# Working on Edgeline

Read [CLAUDE.md](CLAUDE.md) in full first: its rules on tests, design and
waiting apply to every agent.

## Chart-first review

**If the chart already communicates something clearly, the surrounding
interface should not repeat it.** Put optional detail behind a click, focus
or hover. Keep risk, live versus simulated state, stale data and execution
warnings visible. Keep an accessible text alternative for chart-only values.

## Pull request handoff

For every pull request you open or update, read
[the PR template](.github/pull_request_template.md) and fill all six sections
in the PR description, including when using the CLI or an API. Write for a
reviewer who cannot see the conversation. Keep simple changes brief and
explain any section that does not apply.

Keep the description current as the diff, risks, checks or merge order change.
Preserve other contributors' context. Before handing off, verify the published
description against the latest diff and flag anything still unverified.
