# Edgeline project brief

Read this alongside CLAUDE.md. Keep it current when a product decision changes.

## Product and design

If the chart already communicates something clearly, the surrounding interface should not repeat it. Keep exact values accessible, preserve visible risk, account mode, stale data and execution warnings. Home is the overview. A waiting setup should make the distance to the next entry clear. A running trade should emphasize P&L and R. Group legs only when a reliable link exists. V5 trade detail should keep the source page in place, center the chart on desktop and use the screen on mobile.

## Terminal

The chart is the primary workspace. Test with an open position, a pending limit, a distant target and an overlapping coach level. Keep the stop in view with context beyond it. Distinguish a proposed change, a submitted order and a confirmed venue order.

The two shaded Fibonacci pockets reflect custom bull and bear templates. See client/src/components/chart-drawings.tsx and shared/fib-forward.ts. Preserve anchor direction, the six ratios and the distinction between touched and untouched levels. Some drawings drive rules. Visual simplification must leave their coordinates and behavior intact.

Market Read is a multi-timeframe summary. Inspect client/src/components/market-read.tsx and shared/market-read.ts together. Distinguish a ranging market from a directional score. Preserve the ability to inspect a timeframe's underlying averages and swings.

## Trading intelligence

Keep the original message, the parser's reading, personal edits, and the rule Edgeline applies distinguishable. Use the record's evidence independently of the coach's tier. A complete set of prices alone cannot establish that the coach explicitly gave them. Show missing evidence honestly. Never treat a generic coach lesson as proof of what a specific message said.

For methodology, consult the relevant Trading Brain topic and coach playbook. When available, local source references are in the private project notes under .git/info/edgeline.md. Keep private links and lesson contents out of Git. The app's file index gives metadata. Owner chat has separate search and read tools in server/chat.ts. See server/playbook-review.ts for advisory assessments and shared/propr.ts for actual trigger logic. Do not silently turn advice into an execution rule.

## Performance

Keep coach outcomes, automated trades and personal trades separate. Review personal decisions in Journal. For recent coach form, use settled wins, losses and breakevens ordered by close time when available. Exclude pending orders and cancellations. A flat breaks a winning or losing streak.

## Engineering

Read AGENTS.md, CLAUDE.md and the PR template. Document scope, side effects, test evidence, limitations and a reviewer handoff. Check the latest main and overlapping PRs. Use synthetic positions and isolated database tests for UI work. Keep parser replay separate from live execution.
