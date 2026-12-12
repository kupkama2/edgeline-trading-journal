// Shared by every bake-off page: Hyperliquid candles (REST snapshot + WebSocket),
// falling back to a seeded fixture when the venue can't be reached, and per-symbol storage.
export type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export const SYMBOLS = ['BTC', 'ETH', 'xyz:XYZ100', 'xyz:GOLD'];
export const FIB = [
  { coeff: 0, color: '#787B86' }, { coeff: 0.382, color: '#4C8DFF' }, { coeff: 0.618, color: '#FF9800' },
  { coeff: 0.66, color: '#FF9800' }, { coeff: 0.7275, color: '#FFB74D' }, { coeff: 0.757, color: '#FFB74D' },
  { coeff: 0.786, color: '#4C8DFF' }, { coeff: 1, color: '#787B86' },
];
export const COLORS = { bg: '#131722', grid: 'rgba(255,255,255,0.03)', up: '#A9ADB8', down: '#3F6FD8', text: '#B2B5BE' };
const HL = 'https://api.hyperliquid.xyz';
export const status: { source: string; live: boolean; ticks: number } = { source: '?', live: false, ticks: 0 };

function fixture(sym: string): Bar[] {
  let s = [...sym].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const base = sym.includes('XYZ100') ? 21000 : sym.includes('GOLD') ? 2650 : sym === 'ETH' ? 3600 : 98000;
  const out: Bar[] = []; let p = base; const t0 = Math.floor(Date.now() / 3600e3) * 3600 - 299 * 3600;
  for (let i = 0; i < 300; i++) {
    const o = p, drift = Math.sin(i / 40) * 0.002, c = o * (1 + drift + (rnd() - 0.5) * 0.012);
    out.push({ time: t0 + i * 3600, open: o, close: c, high: Math.max(o, c) * (1 + rnd() * 0.004), low: Math.min(o, c) * (1 - rnd() * 0.004), volume: rnd() * 100 });
    p = c;
  }
  return out;
}

export async function loadBars(sym: string, interval = '1h'): Promise<Bar[]> {
  try {
    const end = Date.now(), start = end - 300 * 3600e3;
    const r = await fetch(`${HL}/info`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin: sym, interval, startTime: start, endTime: end } }) });
    if (!r.ok) throw new Error(String(r.status));
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) throw new Error('empty');
    status.source = 'Hyperliquid';
    return rows.map((k: any) => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v }));
  } catch (e) {
    status.source = `fixture (Hyperliquid unreachable: ${(e as Error).message})`;
    return fixture(sym);
  }
}

/** Live candle updates; returns a stop function. */
export function streamBars(sym: string, interval: string, onBar: (b: Bar) => void): () => void {
  let ws: WebSocket | null = null; let closed = false;
  try {
    ws = new WebSocket('wss://api.hyperliquid.xyz/ws');
    ws.onopen = () => ws!.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'candle', coin: sym, interval } }));
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.channel !== 'candle') return;
      const k = d.data; status.live = true; status.ticks++;
      onBar({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
    };
    ws.onerror = () => { status.live = false; };
  } catch { /* blocked */ }
  return () => { closed = true; ws?.close(); void closed; };
}

export const store = {
  load(lib: string, sym: string): string | null { try { return localStorage.getItem(`bakeoff:${lib}:${sym}`); } catch { return null; } },
  save(lib: string, sym: string, json: string) { try { localStorage.setItem(`bakeoff:${lib}:${sym}`, json); } catch {} },
};

export function log(msg: string) {
  const el = document.getElementById('log'); if (el) el.textContent = msg + '\n' + el.textContent;
  (window as any).__log = [...((window as any).__log || []), msg];
  console.log('[bakeoff]', msg);
}

export function shell(title: string, tools: string[]): { chartEl: HTMLElement; symEl: HTMLSelectElement; bar: HTMLElement } {
  document.body.innerHTML = `
  <div id="top"><b>${title}</b> <select id="sym">${SYMBOLS.map((s) => `<option>${s}</option>`).join('')}</select>
   ${tools.map((t) => `<button data-tool="${t}">${t}</button>`).join('')}
   <span id="src"></span></div>
  <div id="chart"></div><pre id="log"></pre>`;
  return { chartEl: document.getElementById('chart')!, symEl: document.getElementById('sym') as HTMLSelectElement, bar: document.getElementById('top')! };
}
