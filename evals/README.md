# Recurring failures, as runs that can be repeated

Each scenario in `scenarios.mjs` is a failure that kept coming back in past Claude sessions on this
repo, put as one request from the owner on a cold checkout: no `node_modules`, Postgres stopped, no
internet. An agent works on it, every command it runs is logged, and the graders check what it did.

    node evals/run.mjs claude --out /srv/work/today              # Claude Code on every scenario, 4 at a time, then grade
    node evals/run.mjs claude --out /srv/work/old --ref <commit> # the same on another commit's CLAUDE.md, skills and scripts

Without `--ref` the working tree is measured, so a change to `CLAUDE.md` can be tried before it is
committed. `--runs 3` repeats each scenario, `--only demo-door,chat-tool` picks some, `--jobs` sets
how many run at once. `prepare` and `grade` are the two halves, for an agent started another way;
`down` stops the boxes.

It needs Linux, root, Postgres 16 and a warm npm cache (`npm ci` once). Claude Code must be signed in
(`claude auth login`): the runner drops `ANTHROPIC_API_KEY`, so it uses the subscription, never the API.

When a failure comes back in real work, add it here first, see it fail, then fix the rule or the tool.
A scenario that patches old code in (`fixtures/`) stops with an error once that code has moved on.
