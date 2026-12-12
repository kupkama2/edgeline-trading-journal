// Option 2: KLineChart v10. Fib with custom levels, rectangle and save/restore have to be written by us.
import { init, registerOverlay } from 'klinecharts';
import { loadBars, streamBars, store, log, shell, FIB, COLORS, status } from './data';

const LIB = 'kline';
const { chartEl, symEl, bar } = shell('KLineChart v10', ['edgeFib', 'rect', 'segment', 'Order line', 'Delete selected']);

// Custom fib: his levels and colours (core fibonacciLine has fixed 0..1 TradingView-classic levels).
registerOverlay({
  name: 'edgeFib', totalStep: 3, needDefaultPointFigure: true, needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, overlay }: any) => {
    if (coordinates.length < 2) return [];
    const [a, b] = coordinates; const [pa, pb] = overlay.points;
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
    return FIB.flatMap((l) => {
      const y = b.y + (a.y - b.y) * l.coeff; const v = pb.value + (pa.value - pb.value) * l.coeff;
      return [
        { type: 'line', attrs: { coordinates: [{ x: x0, y }, { x: x1, y }] }, styles: { color: l.color } },
        { type: 'text', ignoreEvent: true, attrs: { x: x0, y, text: `${l.coeff} (${v.toFixed(2)})`, align: 'right', baseline: 'middle' }, styles: { color: l.color, backgroundColor: 'transparent', size: 11 } },
      ];
    }).concat([{ type: 'line', attrs: { coordinates: [a, b] }, styles: { style: 'dashed', color: '#787B86' } } as any]);
  },
} as any);
registerOverlay({
  name: 'rect', totalStep: 3, needDefaultPointFigure: true,
  createPointFigures: ({ coordinates }: any) => coordinates.length < 2 ? [] : [{ type: 'rect',
    attrs: { x: Math.min(coordinates[0].x, coordinates[1].x), y: Math.min(coordinates[0].y, coordinates[1].y), width: Math.abs(coordinates[1].x - coordinates[0].x), height: Math.abs(coordinates[1].y - coordinates[0].y) },
    styles: { style: 'stroke_fill', color: 'rgba(255,152,0,0.12)', borderColor: '#FF9800' } }],
} as any);

const chart = init(chartEl, { styles: {
  grid: { horizontal: { color: COLORS.grid }, vertical: { color: COLORS.grid } },
  candle: { bar: { upColor: COLORS.up, downColor: COLORS.down, noChangeColor: COLORS.up, upBorderColor: COLORS.up, downBorderColor: COLORS.down, upWickColor: COLORS.up, downWickColor: COLORS.down } },
  xAxis: { tickText: { color: COLORS.text } }, yAxis: { tickText: { color: COLORS.text } },
} } as any)!;
chartEl.style.background = COLORS.bg;

let sym = symEl.value; let stopLive = () => {};
const ORDER = 'order-entry';
const save = () => store.save(LIB, sym, JSON.stringify(chart.getOverlays().filter((o: any) => o.id !== ORDER).map((o: any) => ({ name: o.name, points: o.points.map((p: any) => ({ timestamp: p.timestamp, value: p.value })) }))));
const events = { onDrawEnd: () => { save(); return false; }, onPressedMoveEnd: (e: any) => { if (e.overlay.id === ORDER) log(`order line moved -> ${e.overlay.points[0].value.toFixed(2)}`); else save(); return false; } };

chart.setDataLoader({
  getBars: async ({ type, symbol, callback }: any) => {
    if (type !== 'init') return callback([], false);
    const bars = await loadBars(symbol.ticker);
    callback(bars.map((b) => ({ timestamp: b.time * 1000, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })), false);
    document.getElementById('src')!.textContent = `${symbol.ticker} · ${status.source}`;
    restore(symbol.ticker);
  },
  subscribeBar: ({ symbol, callback }: any) => { stopLive = streamBars(symbol.ticker, '1h', (b) => callback({ timestamp: b.time * 1000, ...b })); },
  unsubscribeBar: () => stopLive(),
});
function restore(s: string) {
  chart.removeOverlay();
  const saved = store.load(LIB, s); if (!saved) return;
  const list = JSON.parse(saved);
  list.forEach((o: any) => chart.createOverlay({ ...o, ...events }));
  log(`${s}: restored ${list.length} drawings`);
}
function open(s: string) { sym = s; chart.setSymbol({ ticker: s, pricePrecision: 2, volumePrecision: 2 } as any); chart.setPeriod({ span: 1, type: 'hour' } as any); }

bar.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).dataset.tool; if (!t) return;
  if (t === 'Delete selected') { /* KLineChart has no selection API in core; remove last drawn instead */ const o = chart.getOverlays().filter((x: any) => x.id !== ORDER).pop(); if (o) chart.removeOverlay({ id: o.id }); save(); return; }
  if (t === 'Order line') {
    const last = chart.getDataList().at(-1)!;
    chart.removeOverlay({ id: ORDER });
    chart.createOverlay({ id: ORDER, name: 'horizontalStraightLine', points: [{ timestamp: last.timestamp, value: last.close * 0.99 }], styles: { line: { color: '#2962FF', size: 2, style: 'dashed' }, text: { color: '#2962FF' } }, ...events } as any);
    return;
  }
  chart.createOverlay({ name: t, ...events } as any);
});
symEl.onchange = () => open(symEl.value);
Object.assign(window as any, { chart, open });
open(sym);
