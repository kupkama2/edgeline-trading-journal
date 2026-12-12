# Chart library bake-off (throwaway, 12 Dec 2026)

Standalone Vite pages, not part of the app. One page per candidate, same checks:
fib with Martin's levels (0.382/0.618/0.66/0.7275/0.757/0.786), draggable order line that reports
its price, drawings saved per symbol (localStorage) and restored, Hyperliquid candles (REST + WebSocket,
BTC/ETH/xyz:XYZ100/xyz:GOLD) with a seeded fixture fallback when the venue is unreachable.

- lt.html: Lightweight Charts v5 + difurious line-tools (core, fib, long/short, rectangle, lines). Not on npm:
  clone the repos next to this folder and `npx rollup -c` each (see vite.config.ts aliases).
- lcd.html: Lightweight Charts v5 + `lightweight-charts-drawing` (npm).
- kline.html: KLineChart v10 (fib and rectangle written as custom overlays).
- oa.html: `openalgo-charts` (own engine) with its draw and trade tiers.

Run: `npm i -D vite && npm i lightweight-charts@5 klinecharts@10 openalgo-charts lightweight-charts-drawing tslib`,
then `npx vite --port 5199`. Tests: `node tests/<page>.cjs` (Playwright).
