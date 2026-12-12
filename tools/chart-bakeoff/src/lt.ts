// Option 1: Lightweight Charts v5 (Edgeline's engine) + difurious line-tools plugin.
import { createChart, CandlestickSeries, LineStyle } from 'lightweight-charts';
import { createLineToolsPlugin } from 'lightweight-charts-line-tools-core';
import { LineToolFibRetracement } from 'lightweight-charts-line-tools-fib-retracement';
import { LineToolLongShortPosition } from 'lightweight-charts-line-tools-long-short-position';
import { LineToolRectangle } from 'lightweight-charts-line-tools-rectangle';
import { LineToolHorizontalLine, LineToolTrendLine } from 'lightweight-charts-line-tools-lines';
import { loadBars, streamBars, store, log, shell, FIB, COLORS, status } from './data';

const LIB = 'lt';
const { chartEl, symEl, bar } = shell('LWC + line-tools', ['FibRetracement', 'LongShortPosition', 'Rectangle', 'TrendLine', 'Order line', 'Delete selected']);
const chart = createChart(chartEl, { autoSize: true, layout: { background: { color: COLORS.bg }, textColor: COLORS.text },
  grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } }, timeScale: { timeVisible: true } });
const series = chart.addSeries(CandlestickSeries, { upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down });
const tools = createLineToolsPlugin(chart, series);
tools.registerLineTool('FibRetracement', LineToolFibRetracement as any);
tools.registerLineTool('LongShortPosition', LineToolLongShortPosition as any);
tools.registerLineTool('Rectangle', LineToolRectangle as any);
tools.registerLineTool('HorizontalLine', LineToolHorizontalLine as any);
tools.registerLineTool('TrendLine', LineToolTrendLine as any);

const fibOptions = { levels: FIB.map((l) => ({ ...l, opacity: 0, distanceFromCoeffEnabled: false, distanceFromCoeff: 0 })), line: { width: 1, style: LineStyle.Solid } };
const ORDER_ID = 'order-entry';
let sym = symEl.value; let stop = () => {};

async function open(s: string) {
  stop(); sym = s;
  tools.removeAllLineTools();
  const bars = await loadBars(s);
  series.setData(bars as any);
  chart.timeScale().fitContent();
  const saved = store.load(LIB, s);
  if (saved) { tools.importLineTools(saved); log(`${s}: restored ${JSON.parse(saved).length} drawings`); }
  stop = streamBars(s, '1h', (b) => series.update(b as any));
  document.getElementById('src')!.textContent = `${s} · ${status.source}`;
}

tools.subscribeLineToolsAfterEdit((p: any) => {
  const t = p.selectedLineTool;
  if (t.id === ORDER_ID) log(`order line moved -> ${t.points[0].price.toFixed(2)} (${p.stage})`);
  else log(`${t.toolType} ${p.stage}`);
  const json = tools.exportLineTools(); store.save(LIB, sym, json);
});

bar.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).dataset.tool; if (!t) return;
  if (t === 'Delete selected') { tools.removeSelectedLineTools(); store.save(LIB, sym, tools.exportLineTools()); return; }
  if (t === 'Order line') {
    const last = (series.data().at(-1) as any).close;
    tools.createOrUpdateLineTool('HorizontalLine', [{ timestamp: (series.data().at(-1) as any).time, price: last * 0.99 }] as any,
      { line: { color: '#2962FF', width: 2, style: LineStyle.Dashed }, text: { value: 'BUY LIMIT', font: { color: '#2962FF', size: 11 } } } as any, ORDER_ID);
    log('order line placed'); return;
  }
  tools.addLineTool(t as any, [], (t === 'FibRetracement' ? fibOptions : {}) as any);
});
symEl.onchange = () => open(symEl.value);
Object.assign(window as any, { chart, series, tools, open, fibOptions, LIB });
open(sym);
