// Option 3: OpenAlgo Charts (own engine) + its draw and trade tiers.
import { createChart, darkTheme } from 'openalgo-charts';
import { DrawingController } from 'openalgo-charts/draw';
import { loadBars, streamBars, store, log, shell, FIB, COLORS, status } from './data';

const LIB = 'oa';
const { chartEl, symEl, bar } = shell('OpenAlgo Charts', ['fib-retracement', 'long-position', 'rectangle', 'trend-line', 'Order line', 'Delete selected']);
const chart: any = createChart(chartEl, { theme: { ...darkTheme, background: COLORS.bg, grid: COLORS.grid, upColor: COLORS.up, downColor: COLORS.down, wickUpColor: COLORS.up, wickDownColor: COLORS.down } } as any);
const series: any = chart.addSeries('candlestick');
const draw: any = new DrawingController(chart, { magnet: 'weak' });
const fibStyle = { levels: FIB.map((l) => ({ ratio: l.coeff, color: l.color, enabled: true })) };
let sym = symEl.value; let stop = () => {}; let loading = false; let bars: any[] = [];

async function open(s: string) {
  stop(); sym = s; loading = true;
  draw.clear();
  bars = await loadBars(s); series.setData(bars); chart.fitContent();
  const saved = store.load(LIB, s);
  if (saved) { draw.fromJSON(JSON.parse(saved)); log(`${s}: restored ${JSON.parse(saved).drawings.length} drawings`); }
  loading = false;
  stop = streamBars(s, '1h', (b) => series.update(b));
  document.getElementById('src')!.textContent = `${s} · ${status.source}`;
}
const persist = () => { if (!loading) store.save(LIB, sym, JSON.stringify(draw.toJSON())); };
chart.on('drawing:change', (e: any) => {
  if (e.kind === 'add') for (const id of e.ids) { const d = draw.get(id); if (d?.tool === 'fib-retracement') draw.update(id, { style: { ...d.style, ...fibStyle } }); }
  persist();
});
chart.trading.on('trading:order_modify', (e: any) => { log(`order line moved -> ${e.newPrice.toFixed(2)}`); chart.trading.upsertOrder({ ...chart.trading.getOrders()[0], price: e.newPrice }); });

bar.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).dataset.tool; if (!t) return;
  if (t === 'Delete selected') { draw.removeMany(draw.selection()); persist(); return; }
  if (t === 'Order line') { const last = bars.at(-1); chart.trading.setOrders([{ id: 'o1', type: 'limit', side: 'buy', price: last.close * 0.99, size: 0.01, draggable: true }]); return; }
  draw.setTool(t);
});
symEl.onchange = () => open(symEl.value);
Object.assign(window as any, { chart, series, draw, open, persist, fibStyle });
open(sym);
