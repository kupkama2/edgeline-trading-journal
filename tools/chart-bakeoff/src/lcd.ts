// Option 1b: Lightweight Charts v5 + lightweight-charts-drawing (deepentropy, npm, 86 tools).
import { createChart, CandlestickSeries } from 'lightweight-charts';
import { DrawingManager, setDefaultStyleOverride, defaultStyleFor, factoryStyleFor } from 'lightweight-charts-drawing';
import { loadBars, streamBars, store, log, shell, FIB, COLORS, status } from './data';

const LIB = 'lcd';
const { chartEl, symEl, bar } = shell('LWC + lightweight-charts-drawing', ['fib-retracement', 'long-position', 'short-position', 'rectangle', 'trend-line', 'Order line', 'Delete selected']);
const chart = createChart(chartEl, { autoSize: true, layout: { background: { color: COLORS.bg }, textColor: COLORS.text },
  grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } }, timeScale: { timeVisible: true } });
const series = chart.addSeries(CandlestickSeries, { upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down });

// His fib becomes the default for every new fib (the "save as default" of TradingView).
setDefaultStyleOverride((kind) => kind === 'fib-retracement'
  ? { ...factoryStyleFor('fib-retracement' as any), levels: FIB.map((l) => ({ ...l, visible: true })), fillBackground: false } as any
  : undefined);
const dm = new DrawingManager(chart, series, { magnet: 'weak' });
const ORDER = 'order-entry';
let sym = symEl.value; let stop = () => {}; let loading = false;

async function open(s: string) {
  stop(); sym = s; loading = true;
  dm.clear();
  series.setData((await loadBars(s)) as any); chart.timeScale().fitContent();
  const saved = store.load(LIB, s);
  if (saved) { dm.importJSON(saved); log(`${s}: restored ${dm.drawings().length} drawings`); }
  loading = false;
  stop = streamBars(s, '1h', (b) => series.update(b as any));
  document.getElementById('src')!.textContent = `${s} · ${status.source}`;
}
dm.on('update', (d: any, prev: any) => { if (d.id === ORDER && d.points[0].price !== prev.points[0].price) log(`order line moved -> ${d.points[0].price.toFixed(2)}`); });
dm.on('add', (d: any) => log(`${d.kind} added`));
dm.on('change', () => { if (!loading) store.save(LIB, sym, dm.exportJSON()); });

bar.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).dataset.tool; if (!t) return;
  if (t === 'Delete selected') { dm.selection().forEach((id) => dm.remove(id)); return; }
  if (t === 'Order line') {
    const last = series.data().at(-1) as any;
    dm.remove(ORDER);
    dm.add({ id: ORDER, kind: 'horizontal-line', points: [{ time: last.time, price: last.close * 0.99 }],
      style: { ...defaultStyleFor('horizontal-line' as any), color: '#2962FF', width: 2, text: 'BUY LIMIT', showLabel: true } } as any);
    return;
  }
  dm.setTool(t as any);
});
symEl.onchange = () => open(symEl.value);
Object.assign(window as any, { chart, series, dm, open });
open(sym);
