import { DataSource, TFS, tfById, marketOpen, nyOffset } from './data.js';
import { LiveFeed } from './live.js';
import { GistSync } from './sync.js';
import { initTrading } from './trading.js';
import { initIdeas } from './ideas.js';
import { sma, ema, bollinger, rsi, macd, vwap, IND_TYPES } from './indicators.js';
import { VolumeProfile, Drawings, DrawController } from './primitives.js';

const LC = window.LightweightCharts;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- storage ----------------
const store = {
  get(k, d) { try { const v = localStorage.getItem('cd.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cd.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('cd.' + k); } catch {} },
  keys() { try { return Object.keys(localStorage).filter(k => k.startsWith('cd.')).map(k => k.slice(3)); } catch { return []; } },
};
const uid = () => Math.random().toString(36).slice(2, 9);
const DEF_INDS = () => [
  { id: uid(), type: 'vol', p: {} },
  { id: uid(), type: 'ema', p: { length: 21 }, color: '#3b82f6' },
  { id: uid(), type: 'sma', p: { length: 50 }, color: '#f59e0b' },
  { id: uid(), type: 'rsi', p: { length: 14, ob: 70, os: 30 }, color: '#8b5cf6' },
];
const APP_VERSION = (new URL(import.meta.url).searchParams.get('v') || 'old').replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d).*/, '$1-$2-$3 $4:$5');
const S = Object.assign({ drawW: 2, theme: 'dark', td: '', fh: '', sym: 'AAPL', tf: '1D', magnet: false, poll: 60, recent: [] }, store.get('settings', {}));
let INDS = store.get('inds', null) || DEF_INDS();
let WL = store.get('wl', null) || { cur: 'a', lists: [{ id: 'a', name: 'My list', items: [['AAPL', 'Apple Inc'], ['MSFT', 'Microsoft Corp'], ['NVDA', 'NVIDIA Corp'], ['AMZN', 'Amazon.com Inc'], ['GOOGL', 'Alphabet Inc Class A'], ['META', 'Meta Platforms Inc'], ['TSLA', 'Tesla Inc'], ['SPY', 'SPDR S&P 500 ETF'], ['QQQ', 'Invesco QQQ Trust']].map(([s, n]) => ({ s, n })) }] };
let syncSoon = () => {}; // replaced once sync is set up
const saveS = () => { store.set('settings', S); syncSoon(); };
const saveInds = () => { store.set('inds', INDS); syncSoon(); };
const saveWL = () => { store.set('wl', WL); syncSoon(); };

// ---------------- icons ----------------
const IC = {
  chart: '<path d="M7 3v18M17 3v18"/><rect x="5" y="7" width="4" height="8" rx=".5"/><rect x="15" y="6" width="4" height="10" rx=".5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  fx: '<path d="M3 17l5-6 4 3 6-8 3 3"/>',
  pen: '<path d="M4 20l4-1L19 8l-3-3L5 16z"/>',
  gear: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  cursor: '<path d="M6 3l12 7-5.5 1.5L10 17z"/>',
  trend: '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>',
  hline: '<path d="M3 12h18"/><circle cx="12" cy="12" r="2"/>',
  vline: '<path d="M12 3v18"/><circle cx="12" cy="12" r="2"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  fib: '<path d="M3 5h18M3 10h18M3 14h18M3 19h18"/>',
  text: '<path d="M5 7V4h14v3M12 4v16M9 20h6"/>',
  magnet: '<path d="M6 3v9a6 6 0 0012 0V3h-4v9a2 2 0 01-4 0V3z"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  trade: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.6 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2V17h5v-1.1c0-.8.4-1.5 1-2A6 6 0 0012 3z"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>',
};
const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
document.querySelectorAll('[data-ic]').forEach(i => i.outerHTML = icon(i.dataset.ic));
$('#setBtn').innerHTML = icon('gear');

// ---------------- theme ----------------
const THEMES = {
  dark: { bg: '#0e1116', text: '#c9d1dc', grid: '#1a2029', line: '#262e3a', accent: '#4c8dff', up: '#16a34a', down: '#dc2626' },
  light: { bg: '#ffffff', text: '#344054', grid: '#eef1f5', line: '#dde2ea', accent: '#2563eb', up: '#16a34a', down: '#dc2626' },
};
const ctrl = { bars: [], sec: 86400, theme: THEMES[S.theme] };

// ---------------- chart ----------------
const chartEl = $('#chart');
const chart = LC.createChart(chartEl, {
  autoSize: true,
  layout: { fontSize: 12, fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', attributionLogo: true },
  crosshair: { mode: LC.CrosshairMode.Normal },
  timeScale: { rightOffset: 8, secondsVisible: false },
  rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.08 } },
});
const candle = chart.addSeries(LC.CandlestickSeries, { borderVisible: false });
const vpLayer = new VolumeProfile(ctrl);
const drLayer = new Drawings(ctrl);
candle.attachPrimitive(vpLayer);
candle.attachPrimitive(drLayer);

function applyTheme() {
  const t = ctrl.theme = THEMES[S.theme];
  document.documentElement.dataset.theme = S.theme;
  document.querySelector('meta[name=theme-color]').content = t.bg;
  $('#themeBtn').innerHTML = icon(S.theme === 'dark' ? 'sun' : 'moon');
  chart.applyOptions({
    layout: { background: { type: 'solid', color: t.bg }, textColor: t.text, panes: { separatorColor: t.line, separatorHoverColor: t.line } },
    grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
    rightPriceScale: { borderColor: t.line },
    timeScale: { borderColor: t.line },
  });
  candle.applyOptions({ upColor: t.up, downColor: t.down, wickUpColor: t.up, wickDownColor: t.down });
  if (ctrl.bars.length) updateIndicators();
  trading.drawChart();
}

// ---------------- indicators on the chart ----------------
let built = []; // { ind, series: [], update(bars), legend(i) }
const lineOpts = (color, extra = {}) => ({ color, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, ...extra });
const toLine = (bars, vals) => { const out = []; for (let i = 0; i < bars.length; i++) if (vals[i] != null) out.push({ time: bars[i].time, value: vals[i] }); return out; };
const fmtVol = v => v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v));
const pxDigits = () => { const b = ctrl.bars[ctrl.bars.length - 1]; return b && b.close < 1 ? 4 : 2; };
const fmtPx = v => v == null || !isFinite(v) ? '—' : v.toFixed(pxDigits());
const num = (v, d = 2) => v == null || !isFinite(v) ? '—' : v.toFixed(d);

function buildIndicators() {
  for (const b of built) for (const s of b.series) chart.removeSeries(s);
  built = [];
  while (chart.panes().length > 1) chart.removePane(chart.panes().length - 1);
  vpLayer.opts = null;
  const tf = tfById(S.tf);
  let pane = 1;
  for (const ind of INDS) {
    if (ind.hidden) continue;
    const T = IND_TYPES[ind.type], p = { ...Object.fromEntries(T.params.map(x => [x[0], x[2]])), ...ind.p };
    const col = ind.color || T.color;
    const lw = ind.w || (ind.type === 'bb' ? 1 : 2);
    const B = { ind, series: [], vals: {} };
    switch (ind.type) {
      case 'sma': case 'ema': {
        const s = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }));
        B.series.push(s);
        B.update = bars => { const c = bars.map(b => b.close); B.vals.v = (ind.type === 'sma' ? sma : ema)(c, Math.max(1, p.length | 0)); s.setData(toLine(bars, B.vals.v)); };
        B.legend = i => `<span style="color:${col}">${T.name} ${p.length} <b>${fmtPx(B.vals.v[i])}</b></span>`;
        break;
      }
      case 'bb': {
        const mid = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw, lineStyle: LC.LineStyle.Dashed, lastValueVisible: false }));
        const up = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }));
        const lo = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }));
        B.series.push(mid, up, lo);
        B.update = bars => { B.vals = bollinger(bars.map(b => b.close), Math.max(2, p.length | 0), +p.mult || 2); mid.setData(toLine(bars, B.vals.mid)); up.setData(toLine(bars, B.vals.up)); lo.setData(toLine(bars, B.vals.lo)); };
        B.legend = i => `<span style="color:${col}">BB ${p.length} ${p.mult} <b>${fmtPx(B.vals.up[i])} ${fmtPx(B.vals.mid[i])} ${fmtPx(B.vals.lo[i])}</b></span>`;
        break;
      }
      case 'vwap': {
        if (!tf.intra) { B.update = () => {}; B.legend = () => `<span class="muted">VWAP: intraday timeframes only</span>`; break; }
        const s = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }));
        B.series.push(s);
        B.update = bars => { B.vals.v = vwap(bars); s.setData(toLine(bars, B.vals.v)); };
        B.legend = i => `<span style="color:${col}">VWAP <b>${fmtPx(B.vals.v[i])}</b></span>`;
        break;
      }
      case 'vol': {
        const s = chart.addSeries(LC.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
        s.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
        B.series.push(s);
        B.update = bars => {
          const t = ctrl.theme, u = t.up + '73', d = t.down + '73';
          s.setData(bars.map(b => ({ time: b.time, value: b.volume, color: b.close >= b.open ? u : d })));
        };
        B.legend = i => `<span>Vol <b>${ctrl.bars[i] ? fmtVol(ctrl.bars[i].volume) : '—'}</b></span>`;
        break;
      }
      case 'vp': {
        vpLayer.opts = { rows: +p.rows || 32, va: +p.va || 70, color: col };
        B.update = () => vpLayer.redraw();
        B.legend = () => `<span style="color:${col}">Vol profile ${p.rows}</span>`;
        break;
      }
      case 'rsi': {
        const s = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }), pane);
        for (const [v, st] of [[+p.ob, LC.LineStyle.Dashed], [+p.os, LC.LineStyle.Dashed], [50, LC.LineStyle.Dotted]])
          s.createPriceLine({ price: v, color: ctrl.theme.text + '80', lineWidth: 1, lineStyle: st, axisLabelVisible: false });
        B.series.push(s); B.pane = pane++;
        B.update = bars => { B.vals.v = rsi(bars.map(b => b.close), Math.max(2, p.length | 0)); s.setData(toLine(bars, B.vals.v)); };
        B.legend = i => `<span style="color:${col}">RSI ${p.length} <b>${num(B.vals.v[i])}</b></span>`;
        break;
      }
      case 'macd': {
        const h = chart.addSeries(LC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
        const m = chart.addSeries(LC.LineSeries, lineOpts(col, { lineWidth: lw }), pane);
        const sg = chart.addSeries(LC.LineSeries, lineOpts('#f97316', { lineWidth: lw }), pane);
        B.series.push(h, m, sg); B.pane = pane++;
        B.update = bars => {
          B.vals = macd(bars.map(b => b.close), p.fast | 0 || 12, p.slow | 0 || 26, p.signal | 0 || 9);
          const t = ctrl.theme;
          h.setData(bars.map((b, i) => B.vals.hist[i] == null ? { time: b.time } : { time: b.time, value: B.vals.hist[i], color: (B.vals.hist[i] >= 0 ? t.up : t.down) + '99' }));
          m.setData(toLine(bars, B.vals.line)); sg.setData(toLine(bars, B.vals.sig));
        };
        B.legend = i => `<span style="color:${col}">MACD ${p.fast} ${p.slow} ${p.signal} <b>${num(B.vals.line?.[i], 3)}</b> <b style="color:#f97316">${num(B.vals.sig?.[i], 3)}</b> <b>${num(B.vals.hist?.[i], 3)}</b></span>`;
        break;
      }
    }
    built.push(B);
  }
  sizePanes();
  if (ctrl.bars.length) updateIndicators();
}
function sizePanes() {
  const panes = chart.panes();
  const H = chartEl.clientHeight, sub = H < 380 ? 0.22 : H < 500 ? 0.3 : 0.24;
  panes.forEach((p, i) => p.setStretchFactor(i ? sub : 1));
  requestAnimationFrame(renderLegend);
}
function updateIndicators() { for (const b of built) b.update(ctrl.bars); renderLegend(); }

// ---------------- legend ----------------
let hoverIdx = null;
function renderLegend() {
  const bars = ctrl.bars, box = $('#legends');
  if (!bars.length) { box.innerHTML = ''; return; }
  const i = hoverIdx == null ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, hoverIdx));
  const b = bars[i], prev = bars[i - 1];
  const ch = prev ? b.close - prev.close : 0, pct = prev ? ch / prev.close * 100 : 0;
  const cls = ch >= 0 ? 'up' : 'down';
  const head = `<span class="t">${esc(S.sym)} · ${S.tf}</span><span>O <b class="${cls}">${fmtPx(b.open)}</b></span><span>H <b class="${cls}">${fmtPx(b.high)}</b></span><span>L <b class="${cls}">${fmtPx(b.low)}</b></span><span>C <b class="${cls}">${fmtPx(b.close)}</b></span><span class="${cls}">${ch >= 0 ? '+' : ''}${fmtPx(ch)} (${pct.toFixed(2)}%)</span>`;
  const main = built.filter(x => !x.pane).map(x => x.legend(i)).join('');
  const panes = chart.panes();
  const top0 = chartEl.getBoundingClientRect().top;
  let html = `<div class="lg0"><div class="lg">${head}</div>${main ? `<div class="lg">${main}</div>` : ''}</div>`;
  for (const x of built.filter(x => x.pane)) {
    const el = panes[x.pane] && panes[x.pane].getHTMLElement();
    if (!el) continue;
    html += `<div class="lg" style="top:${Math.round(el.getBoundingClientRect().top - top0 + 4)}px">${x.legend(i)}</div>`;
  }
  box.innerHTML = html;
}
chart.subscribeCrosshairMove(p => { hoverIdx = p.logical == null || p.point == null ? null : Math.round(p.logical); renderLegend(); });
new ResizeObserver(() => requestAnimationFrame(renderLegend)).observe(chartEl);

// ---------------- drawings ----------------
let tool = null;
let undoStack = [];
const clean = items => items.map(({ _box, _handles, ...d }) => d);
function loadDrawings() { drLayer.items = store.get('dr.' + S.sym, []); drLayer.selected = null; undoStack = []; drLayer.redraw(); onSelect(null); }
function saveDrawings() { if (drLayer.items.length) store.set('dr.' + S.sym, clean(drLayer.items)); else store.del('dr.' + S.sym); syncSoon(); }
function snapshot() { undoStack.push(JSON.stringify(clean(drLayer.items))); if (undoStack.length > 60) undoStack.shift(); }
function undo() {
  if (!undoStack.length) return toast('Nothing to undo');
  drLayer.items = JSON.parse(undoStack.pop()); drLayer.selected = null; onSelect(null); saveDrawings(); drLayer.redraw();
}
const dc = new DrawController({
  el: chartEl, chart, series: candle, layer: drLayer,
  getTool: () => tool, setTool: t => setTool(t), magnet: () => S.magnet,
  onChange: ph => ph === 'before' ? snapshot() : saveDrawings(),
  onSelect: d => onSelect(d),
  askText: v => askText('Text note', v),
  getWidth: () => S.drawW,
});
const TOOLS = [['cursor', 'Select / move (Esc)'], ['trend', 'Trend line'], ['hline', 'Horizontal line'], ['vline', 'Vertical line'], ['rect', 'Rectangle'], ['fib', 'Fibonacci retracement'], ['text', 'Text note']];
function renderTools() {
  $('#tools').innerHTML = TOOLS.map(([id, t]) => `<button data-tool="${id}" title="${t}" aria-label="${t}" class="${(tool || 'cursor') === id ? 'on' : ''}">${icon(id)}</button>`).join('') +
    `<hr><button data-act="magnet" title="Magnet: snap to open/high/low/close" aria-label="Magnet" class="${S.magnet ? 'on' : ''}">${icon('magnet')}</button>` +
    `<button data-act="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${icon('undo')}</button>` +
    `<button data-act="clear" title="Remove all drawings on this symbol" aria-label="Remove all drawings">${icon('trash')}</button>`;
}
function setTool(t) {
  tool = t === 'cursor' ? null : t;
  dc.reset();
  $('#pending').hidden = true;
  renderTools();
}
$('#tools').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tool) { setTool(b.dataset.tool); if (tool) onSelect(null); return; }
  if (b.dataset.act === 'magnet') { S.magnet = !S.magnet; saveS(); renderTools(); toast(S.magnet ? 'Magnet on: points snap to candle prices' : 'Magnet off'); }
  if (b.dataset.act === 'undo') undo();
  if (b.dataset.act === 'clear') {
    if (!drLayer.items.length) return toast('No drawings on ' + S.sym);
    if (await confirmBox(`Remove all ${drLayer.items.length} drawings on ${S.sym}?`, 'Remove all')) { snapshot(); drLayer.items = []; drLayer.selected = null; onSelect(null); saveDrawings(); drLayer.redraw(); }
  }
});
// "tap the second point" hint
setInterval(() => { $('#pending').hidden = !(dc.act && dc.act.kind === 'await2'); }, 200);

const SWATCH = ['#4c8dff', '#f59e0b', '#16a34a', '#dc2626', '#a855f7', '#ec4899', '#94a3b8'];
function onSelect(d) {
  const bar = $('#ctxBar');
  if (!d) { bar.hidden = true; return; }
  const col = d.color || ctrl.theme.accent;
  bar.innerHTML = SWATCH.map(c => `<button class="sw${c === col ? ' on' : ''}" data-c="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('') +
    (d.type !== 'text' ? '<span class="sep"></span>' + [[1, 'Thin'], [2, 'Medium'], [3.5, 'Thick']].map(([w, t]) => `<button class="lw${(d.width || 2) === w ? ' on' : ''}" data-w="${w}" title="${t} line" aria-label="${t} line"><svg viewBox="0 0 24 24"><path d="M4 12h16" stroke-width="${w}"/></svg></button>`).join('') + '<span class="sep"></span>' : '') +
    (d.type === 'trend' ? `<button class="tx" data-a="ext">${d.ext ? 'No extend' : 'Extend'}</button>` : '') +
    (d.type === 'text' ? `<button class="tx" data-a="edit">Edit</button>` : '') +
    `<button class="tx" data-a="del" style="color:var(--down)">Delete</button>`;
  bar.hidden = false;
}
$('#ctxBar').addEventListener('click', async e => {
  const b = e.target.closest('button'), d = drLayer.selected; if (!b || !d) return;
  snapshot();
  if (b.dataset.c) d.color = b.dataset.c;
  if (b.dataset.w) { d.width = +b.dataset.w; S.drawW = d.width; saveS(); }
  if (b.dataset.a === 'ext') d.ext = !d.ext;
  if (b.dataset.a === 'edit') { const t = await askText('Text note', d.text); if (t) d.text = t; }
  if (b.dataset.a === 'del') { drLayer.items = drLayer.items.filter(x => x !== d); drLayer.selected = null; }
  saveDrawings(); drLayer.redraw(); onSelect(drLayer.selected);
});

// ---------------- data ----------------
const ds = new DataSource({ getKeys: () => ({ td: S.td, fh: S.fh }), onStatus: m => setStatus(m, true) });
let loadToken = 0, lastLoad = 0, headerQuote = null;

function setStatus(text, warn = false) { const s = $('#status'); s.textContent = text; s.classList.toggle('warn', warn); }
function baseStatus() {
  if (ds.demo) return setStatus('Demo data, not real prices · add your free API keys in Settings', true);
  const b = ctrl.bars[ctrl.bars.length - 1];
  const t = b ? new Date(b.time * 1000).toISOString().slice(tfById(S.tf).intra ? 11 : 0, tfById(S.tf).intra ? 16 : 10) : '';
  const src = live.flowing ? 'Live trades (Finnhub), corrected by Twelve Data' : 'Twelve Data';
  setStatus(`${src} · ${marketOpen() ? 'market open' : 'market closed'} · last bar ${t} NY`);
}
function showMsg(html) { const m = $('#msg'); m.hidden = !html; m.innerHTML = html ? `<div class="box">${html}</div>` : ''; }

async function load(reset) {
  const sym = S.sym, tf = tfById(S.tf), token = ++loadToken;
  if (reset) { setStatus('Loading ' + sym + '…'); showMsg(null); }
  try {
    const bars = await ds.candles(sym, tf, { fresh: !reset });
    if (token !== loadToken) return;
    if (!bars.length) throw new Error('No data for ' + sym);
    applyBars(bars, reset);
    lastLoad = Date.now();
    baseStatus();
    refreshHeaderQuote();
  } catch (e) {
    if (token !== loadToken || e.message === 'cancelled') return;
    if (reset) {
      ctrl.bars = []; candle.setData([]); updateIndicators(); drLayer.redraw();
      showMsg(`<p><b>Couldn't load ${esc(sym)} (${tf.id})</b></p><p class="muted">${esc(e.message)}</p><div class="btnRow" style="justify-content:center"><button class="btn primary" data-go="search">Change symbol</button><button class="btn" data-go="retry">Try again</button><button class="btn" data-go="set">Settings</button></div>`);
      setStatus('');
    } else toast(e.message);
  }
}
$('#msg').addEventListener('click', e => {
  const g = e.target.closest('[data-go]')?.dataset.go;
  if (g === 'search') openSearch(); if (g === 'retry') load(true); if (g === 'set') openSettings();
});

function applyBars(bars, reset) {
  const tf = tfById(S.tf);
  const prevLast = ctrl.bars.length ? ctrl.bars[ctrl.bars.length - 1].time : 0;
  ctrl.bars = bars; ctrl.sec = tf.sec;
  const d = bars[bars.length - 1].close < 1 ? 4 : 2;
  candle.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: 1 / 10 ** d } });
  if (reset) {
    candle.setData(bars);
    chart.timeScale().applyOptions({ timeVisible: tf.intra });
    resetView();
  } else {
    const from = Math.min(ds.mergeFrom ?? prevLast, prevLast);
    for (const b of bars) if (b.time >= from) candle.update(b, b.time < prevLast);
  }
  updateIndicators();
  updateHeader();
  drLayer.redraw();
  trading.checkBars(S.sym, bars, tf.sec);
  trading.setPx(S.sym, bars[bars.length - 1].close, Date.now(), 'chart');
  trading.drawChart();
}

// Show the latest candles with every price scale fitted to them again.
// (Dragging the chart up or down switches automatic price scaling off; it stays off until reset here.)
function resetView() {
  const n = ctrl.bars.length;
  if (!n) return;
  try { for (const p of chart.panes()) for (const id of ['right', 'left']) try { p.priceScale(id).applyOptions({ autoScale: true }); } catch {} } catch {}
  try { candle.priceScale().applyOptions({ autoScale: true }); } catch {}
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - (chartEl.clientWidth < 600 ? 90 : 160)), to: n + 6 });
}
$('#fitBtn').onclick = () => resetView();

function updateHeader() {
  $('#symName').textContent = S.sym;
  const bars = ctrl.bars;
  if (!bars.length) { $('#symPx').textContent = ''; $('#symChg').textContent = ''; return; }
  const last = bars[bars.length - 1];
  let price = last.close, prevClose;
  if (headerQuote && headerQuote.sym === S.sym && headerQuote.price) { price = headerQuote.price; prevClose = headerQuote.prev ?? price - headerQuote.chg; }
  else if (tfById(S.tf).intra) {
    const day = Math.floor(last.time / 86400);
    for (let i = bars.length - 1; i >= 0; i--) if (Math.floor(bars[i].time / 86400) < day) { prevClose = bars[i].close; break; }
  } else prevClose = bars[bars.length - 2]?.close;
  $('#symPx').textContent = fmtPx(price);
  const c = $('#symChg');
  if (prevClose) {
    const ch = price - prevClose;
    c.textContent = `${ch >= 0 ? '+' : ''}${fmtPx(ch)} (${(ch / prevClose * 100).toFixed(2)}%)`;
    c.className = 'num ' + (ch >= 0 ? 'up' : 'down');
    $('#symPx').className = 'num ' + (ch >= 0 ? 'up' : 'down');
  } else c.textContent = '';
}
async function refreshHeaderQuote() {
  if (!S.fh) { headerQuote = null; return; }
  const sym = S.sym;
  try { const q = await ds.quote(sym); if (q && !q.missing && sym === S.sym) { headerQuote = { ...q, sym }; updateHeader(); trading.setPx(sym, q.price, q.t ? q.t * 1000 : Date.now(), 'quote'); } } catch {}
}

// ---------------- live trades (Finnhub stream) ----------------
const live = new LiveFeed({ getKey: () => S.fh, onTrade: (s, p, ms, v) => onTrade(s, p, ms, v), onState: () => renderLive() });
let nyOff = nyOffset(), chartDirty = false, indDirty = false, markerLen = 0;
const wlDirty = new Set();
setInterval(() => { nyOff = nyOffset(); }, 60000);

function liveSubs() {
  const syms = new Set([S.sym, ...trading.openSymbols()]);
  if (screen === 'wl') for (const it of curList().items) syms.add(it.s);
  live.watch(syms);
}
// connect only while the page is visible, a key is set and the market is open
function liveCheck() {
  const want = S.fh && !ds.demo && !document.hidden && marketOpen();
  if (want) live.start(); else if (live.state !== 'off') live.stop();
  renderLive();
}
setInterval(liveCheck, 15000);
document.addEventListener('visibilitychange', liveCheck);

function renderLive() {
  const el = $('#liveDot');
  if (!S.fh || ds.demo) { el.hidden = true; return; }
  el.hidden = false;
  let cls, label, tip;
  if (!marketOpen()) { cls = 'off'; label = 'Closed'; tip = 'Live updates resume when the US market opens (9:30 New York time).'; }
  else if (live.flowing) { cls = 'on'; label = 'Live'; tip = 'Live: the last candle moves with each trade (Finnhub). Twelve Data corrects candles every 5 minutes.'; }
  else if (live.state === 'live') { cls = 'idle'; label = 'Live'; tip = 'Connected, waiting for trades.'; }
  else if (live.state === 'connecting') { cls = 'wait'; label = 'Live'; tip = 'Connecting to live trades…'; }
  else if (live.state === 'error') { cls = 'wait'; label = 'Live'; tip = 'Live trades unavailable: ' + (live.error || 'reconnecting') + '. The chart still updates every minute.'; }
  else { cls = 'off'; label = 'Live'; tip = 'Live trades off.'; }
  el.className = 'live ' + cls;
  el.title = tip;
  el.dataset.tip = tip;
  el.querySelector('span').textContent = label;
}
$('#liveDot').onclick = () => toast($('#liveDot').dataset.tip || '');

function onTrade(sym, p, ms, v) {
  const t = Math.floor(ms / 1000) + nyOff;
  const mins = Math.floor((t % 86400) / 60);
  if (mins < 570 || mins >= 960) return; // regular session only, like the candles
  trading.setPx(sym, p, ms, 'live');
  if (sym === S.sym) {
    if (headerQuote && headerQuote.sym === sym) headerQuote.price = p;
    if (ctrl.bars.length && applyTrade(t, p, v)) chartDirty = true;
  }
  const q = quotes.get(sym);
  if (q && q.prev) { q.price = p; q.chg = p - q.prev; q.pct = q.chg / q.prev * 100; wlDirty.add(sym); }
}

// Put one trade into the right candle. Returns true if the chart changed.
function applyTrade(t, p, v) {
  const bars = ctrl.bars, tf = tfById(S.tf), last = bars[bars.length - 1];
  const day = Math.floor(t / 86400) * 86400;
  let time;
  if (tf.intra) {
    if (t < last.time) return false;
    const sameDay = Math.floor(last.time / 86400) * 86400 === day;
    if (sameDay && t < last.time + tf.sec) time = last.time;
    else if (sameDay) time = last.time + Math.floor((t - last.time) / tf.sec) * tf.sec;
    else { const open = day + 570 * 60; time = open + Math.floor((t - open) / tf.sec) * tf.sec; }
  } else if (tf.id === '1D') {
    if (day < last.time) return false;
    time = day;
  } else {
    if (t < last.time) return false;
    time = t < last.time + 7 * 86400 ? last.time : day - ((new Date(day * 1000).getUTCDay() + 6) % 7) * 86400;
  }
  if (time === last.time) {
    last.high = Math.max(last.high, p); last.low = Math.min(last.low, p); last.close = p; last.volume += v;
  } else {
    bars.push({ time, open: p, high: p, low: p, close: p, volume: v });
  }
  indDirty = true;
  return true;
}

// draw at most 4 times a second; indicators once a second
setInterval(() => {
  if (chartDirty) { chartDirty = false; const nb = ctrl.bars.length; if (nb !== markerLen) { markerLen = nb; trading.drawChart(); } candle.update(ctrl.bars[ctrl.bars.length - 1]); updateHeader(); baseStatus(); if (hoverIdx == null) renderLegend(); }
  if (wlDirty.size && screen === 'wl' && !wlEdit) { for (const s of wlDirty) updateWLRow(s); wlDirty.clear(); }
}, 250);
setInterval(() => {
  if (indDirty && !document.hidden) { indDirty = false; updateIndicators(); }
  renderLive();
}, 1000);

// polling while the chart is visible and the market is open
setInterval(() => {
  if (document.hidden || screen !== 'chart' || ds.demo || !ctrl.bars.length) return;
  const tf = tfById(S.tf);
  // with live trades flowing, Twelve Data only corrects the candles every 5 minutes
  const every = (tf.intra && !live.flowing ? S.poll : Math.max(300, S.poll)) * 1000;
  if (Date.now() - lastLoad < every) return;
  if (!marketOpen()) { baseStatus(); return; }
  lastLoad = Date.now();
  load(false);
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && screen === 'chart' && Date.now() - lastLoad > 60000) load(false); });

function setSymbol(sym, name) {
  sym = sym.trim().toUpperCase();
  if (!sym) return;
  S.sym = sym;
  S.recent = [{ s: sym, n: name || S.recent.find(r => r.s === sym)?.n || '' }, ...S.recent.filter(r => r.s !== sym)].slice(0, 12);
  saveS();
  headerQuote = null;
  liveSubs();
  setTool(null);
  loadDrawings();
  updateHeader();
  load(true);
}
function setTf(id) {
  S.tf = id; saveS();
  renderTfs();
  buildIndicators(); // VWAP depends on intraday/daily
  load(true);
}
function renderTfs() {
  $('#tfBar').innerHTML = TFS.map(t => `<button role="tab" data-tf="${t.id}" class="${t.id === S.tf ? 'on' : ''}" aria-selected="${t.id === S.tf}">${t.id}</button>`).join('');
  $('#tfBar .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('#tfBar').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b && b.dataset.tf !== S.tf) setTf(b.dataset.tf); });

// ---------------- sheets (dialogs) ----------------
let sheetClose = null;
function openSheet(title, html, onClose) {
  if (sheetClose) closeSheet();
  $('#sheetTitle').textContent = title;
  const sb = $('#sheetBody');
  sb.onclick = sb.oninput = sb.onchange = null; // drop the previous dialog's handlers
  sb.innerHTML = html;
  $('#sheet').hidden = false; $('#sheetBg').hidden = false;
  sheetClose = onClose || (() => {});
  return $('#sheetBody');
}
function closeSheet() {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true; $('#sheetBg').hidden = true;
  const f = sheetClose; sheetClose = null; f && f();
}
$('#sheetX').onclick = closeSheet;
$('#sheetBg').onclick = closeSheet;

function askText(title, value = '', label = 'Text') {
  return new Promise(res => {
    let done = false;
    const body = openSheet(title, `<form id="askF"><div class="field"><label for="askI">${esc(label)}</label><input id="askI" maxlength="80" value="${esc(value)}"></div><div class="btnRow"><button class="btn primary">Save</button><button type="button" class="btn" id="askC">Cancel</button></div></form>`, () => { if (!done) res(null); });
    const inp = body.querySelector('#askI'); setTimeout(() => inp.focus(), 50);
    body.querySelector('#askF').onsubmit = e => { e.preventDefault(); done = true; res(inp.value.trim() || null); closeSheet(); };
    body.querySelector('#askC').onclick = closeSheet;
  });
}
function confirmBox(text, ok = 'OK') {
  return new Promise(res => {
    let done = false;
    const body = openSheet('Please confirm', `<p>${esc(text)}</p><div class="btnRow"><button class="btn primary" id="cfY">${esc(ok)}</button><button class="btn" id="cfN">Cancel</button></div>`, () => { if (!done) res(false); });
    body.querySelector('#cfY').onclick = () => { done = true; res(true); closeSheet(); };
    body.querySelector('#cfN').onclick = closeSheet;
  });
}
let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, t.length > 80 ? 8000 : 2800); }

// ---------------- symbol search ----------------
function resultRows(list) {
  return list.map((r, k) => `<div class="res${k === 0 ? ' hl' : ''}" data-s="${esc(r.symbol)}" data-n="${esc(r.name || '')}"><b>${esc(r.symbol)}</b><span>${esc(r.name || '')}</span><em>${esc(r.type || '')}</em></div>`).join('');
}
function openSearch(initial = '') {
  const body = openSheet('Symbol', `<input id="searchIn" placeholder="Search US stocks and ETFs" autocapitalize="characters" spellcheck="false" autocomplete="off" value="${esc(initial)}"><div id="searchRes" style="margin-top:8px"></div>`);
  const inp = body.querySelector('#searchIn'), out = body.querySelector('#searchRes');
  const showRecent = () => { out.innerHTML = S.recent.length ? `<h3>Recent</h3>${resultRows(S.recent.map(r => ({ symbol: r.s, name: r.n })))}` : '<p class="muted">Type a ticker or company name.</p>'; };
  let t, q = 0;
  const run = () => {
    const v = inp.value.trim();
    if (!v) return showRecent();
    const my = ++q;
    clearTimeout(t);
    t = setTimeout(async () => {
      let res = [];
      try { res = await ds.search(v); } catch (e) { if (my === q) out.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
      if (my !== q) return;
      const typed = v.toUpperCase();
      if (/^[A-Z][A-Z.\-]{0,9}$/.test(typed) && !res.some(r => r.symbol === typed)) res.unshift({ symbol: typed, name: 'Open this ticker', type: '' });
      out.innerHTML = resultRows(res) || '<p class="muted">No matches</p>';
    }, 300);
  };
  inp.oninput = run;
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); const f = out.querySelector('.res'); const v = inp.value.trim(); if (f) { closeSheet(); setSymbol(f.dataset.s, f.dataset.n); } else if (v) { closeSheet(); setSymbol(v); } }
  };
  out.onclick = e => { const r = e.target.closest('.res'); if (r) { closeSheet(); setSymbol(r.dataset.s, r.dataset.n); } };
  run();
  inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
}
$('#symBtn').onclick = () => openSearch();

// ---------------- indicators sheet ----------------
function openIndicators() {
  const body = openSheet('Indicators', '');
  const render = () => {
    const active = INDS.map(ind => {
      const T = IND_TYPES[ind.type];
      const ps = T.params.map(([k, label, dv]) => `<label>${label}<input type="number" inputmode="decimal" step="any" data-k="${k}" value="${esc(ind.p[k] ?? dv)}"></label>`).join('');
      const colorable = !['vol'].includes(ind.type);
      return `<div class="ind" data-id="${ind.id}"><div class="h">
        <input type="checkbox" data-a="vis" ${ind.hidden ? '' : 'checked'} aria-label="Show ${T.name}" style="width:20px;height:20px">
        <b>${T.full}</b>
        ${colorable && ind.type !== 'vp' ? `<select data-a="w" class="wsel" aria-label="Line thickness">${[[1, 'Thin'], [2, 'Medium'], [3, 'Thick']].map(([v, t]) => `<option value="${v}" ${(ind.w || (ind.type === 'bb' ? 1 : 2)) === v ? 'selected' : ''}>${t}</option>`).join('')}</select>` : ''}
        ${colorable ? `<input type="color" data-a="color" value="${ind.color || T.color}" aria-label="Color">` : ''}
        <button class="x" data-a="del" aria-label="Remove">✕</button></div>
        ${ps ? `<div class="ps">${ps}</div>` : ''}</div>`;
    }).join('') || '<p class="muted">No indicators yet.</p>';
    const add = Object.entries(IND_TYPES).map(([k, T]) => {
      const has = INDS.some(i => i.type === k);
      return `<button class="btn" data-add="${k}" ${!T.multi && has ? 'disabled style="opacity:.45"' : ''}>${T.name}<small>${T.full}</small></button>`;
    }).join('');
    body.innerHTML = `<h3>On the chart</h3>${active}<h3>Add</h3><div class="addGrid">${add}</div>`;
  };
  const apply = () => { saveInds(); buildIndicators(); };
  body.onclick = e => {
    const add = e.target.closest('[data-add]');
    if (add && !add.disabled) {
      const k = add.dataset.add, T = IND_TYPES[k];
      const n = INDS.filter(i => i.type === k).length;
      const p = Object.fromEntries(T.params.map(x => [x[0], x[2]]));
      if (k === 'sma' || k === 'ema') p.length = [20, 50, 200, 9, 100][n % 5];
      INDS.push({ id: uid(), type: k, p, color: T.multi && n ? ['#22c55e', '#e11d48', '#eab308', '#06b6d4'][n % 4] : T.color });
      apply(); render(); return;
    }
    const a = e.target.closest('[data-a]'); if (!a) return;
    const ind = INDS.find(i => i.id === a.closest('.ind').dataset.id);
    if (a.dataset.a === 'del') { INDS = INDS.filter(i => i !== ind); apply(); render(); }
  };
  body.onchange = e => {
    const el = e.target, box = el.closest('.ind'); if (!box) return;
    const ind = INDS.find(i => i.id === box.dataset.id);
    if (el.dataset.a === 'vis') ind.hidden = !el.checked;
    else if (el.dataset.a === 'color') ind.color = el.value;
    else if (el.dataset.a === 'w') ind.w = +el.value;
    else if (el.dataset.k) { const v = parseFloat(el.value); if (isFinite(v) && v > 0) ind.p[el.dataset.k] = v; }
    apply();
  };
  render();
}
$('#indBtn').onclick = openIndicators;

// ---------------- settings sheet ----------------
function openSettings() {
  const body = openSheet('Settings', `
    <h3>Data keys (free)</h3>
    <p class="small muted">Keys are stored only in this browser and sent only to the data provider. Without a Twelve Data key the app shows demo data.</p>
    <form id="keysF">
      <div class="field"><label for="kTd">Twelve Data key: charts. Get one free at <a href="https://twelvedata.com/register" target="_blank" rel="noopener">twelvedata.com</a></label><input id="kTd" value="${esc(S.td)}" autocomplete="off" spellcheck="false"></div>
      <div class="field"><label for="kFh">Finnhub key: watchlist prices and search. Free at <a href="https://finnhub.io/register" target="_blank" rel="noopener">finnhub.io</a></label><input id="kFh" value="${esc(S.fh)}" autocomplete="off" spellcheck="false"></div>
      <button class="btn primary">Save keys</button>
    </form>
    <h3>Chart</h3>
    <div class="field"><label for="pollS">Update interval while the market is open</label>
      <select id="pollS">${[[60, 'Every minute'], [120, 'Every 2 minutes'], [300, 'Every 5 minutes']].map(([v, t]) => `<option value="${v}" ${S.poll == v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <label class="switch"><input type="checkbox" id="magS" ${S.magnet ? 'checked' : ''}> Magnet: drawing points snap to candle prices</label>
    <label class="switch"><input type="checkbox" id="thS" ${S.theme === 'light' ? 'checked' : ''}> Light theme</label>
    <h3>Sync between devices</h3>
    <p class="small muted">App version ${esc(APP_VERSION)}: should be the same on all your devices.</p>
    <div id="syncBox"></div>
    <h3>Backup</h3>
    <p class="small muted">Watchlists, indicators, drawings and settings live in this browser only. Save a backup file here and restore it on your other device. Keys are not included.</p>
    <div class="btnRow"><button class="btn" id="bkSave">Download backup</button><label class="btn" for="bkFile" style="display:inline-flex;align-items:center">Restore from file</label><input type="file" id="bkFile" accept=".json,application/json" hidden></div>
    <h3>About</h3>
    <p class="small muted">Free data can be delayed and is not suitable for live order decisions. Twelve Data free plan: about 8 requests per minute and 800 per day; Finnhub free plan: about 60 per minute, plus a live trade stream that moves the last candle during market hours (the green Live dot); live volume is approximate until Twelve Data corrects it every 5 minutes. Volume profile is estimated from the candles on screen. Charts drawn with Lightweight Charts™ by TradingView (Apache 2.0).</p>
    <div class="btnRow"><button class="btn danger" id="resetAll">Reset everything</button></div>`);
  body.querySelector('#keysF').onsubmit = e => {
    e.preventDefault();
    S.td = body.querySelector('#kTd').value.trim(); S.fh = body.querySelector('#kFh').value.trim(); saveS();
    ds.cache.clear(); quotes.clear(); headerQuote = null;
    live.stop(); liveCheck();
    toast(S.td ? 'Keys saved, loading real data' : 'Keys cleared, showing demo data');
    closeSheet(); load(true);
  };
  renderSyncBox(body.querySelector('#syncBox'));
  body.querySelector('#pollS').onchange = e => { S.poll = +e.target.value; saveS(); };
  body.querySelector('#magS').onchange = e => { S.magnet = e.target.checked; saveS(); renderTools(); };
  body.querySelector('#thS').onchange = e => { S.theme = e.target.checked ? 'light' : 'dark'; saveS(); applyTheme(); };
  body.querySelector('#bkSave').onclick = () => {
    const { td, fh, gh, ...settings } = S;
    const dr = {};
    for (const k of store.keys()) if (k.startsWith('dr.')) dr[k.slice(3)] = store.get(k, []);
    const blob = new Blob([JSON.stringify({ app: 'candledesk', v: 1, saved: new Date().toISOString(), settings, inds: INDS, wl: WL, drawings: dr }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `candledesk-backup-${new Date().toLocaleDateString('en-CA')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  body.querySelector('#bkFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (j.app !== 'candledesk') throw new Error('Not a CandleDesk backup file');
      if (!(await confirmBox('Replace your watchlists, indicators, drawings and settings with this backup?', 'Restore'))) return;
      for (const k of store.keys()) if (k.startsWith('dr.')) store.del(k);
      for (const [sym, items] of Object.entries(j.drawings || {})) store.set('dr.' + sym, items);
      store.set('settings', { ...j.settings, td: S.td, fh: S.fh, gh: S.gh });
      if (j.inds) store.set('inds', j.inds);
      if (j.wl) store.set('wl', j.wl);
      location.reload();
    } catch (err) { toast('Restore failed: ' + err.message); }
  };
  body.querySelector('#resetAll').onclick = async () => {
    if (await confirmBox('Delete all watchlists, drawings, indicators, settings and keys from this browser?', 'Reset')) {
      for (const k of store.keys()) store.del(k);
      location.reload();
    }
  };
}
$('#setBtn').onclick = openSettings;
$('#themeBtn').onclick = () => { S.theme = S.theme === 'dark' ? 'light' : 'dark'; saveS(); applyTheme(); };

// ---------------- watchlists ----------------
const quotes = new Map(); // sym -> quote
let wlEdit = false, wlTimer = null;
const curList = () => WL.lists.find(l => l.id === WL.cur) || WL.lists[0];

function renderWL() {
  const L = curList();
  $('#wlTabs').innerHTML = WL.lists.map(l => `<button data-l="${l.id}" class="${l === L ? 'on' : ''}">${esc(l.name)} <span class="muted small">${l.items.length}</span></button>`).join('');
  $('#wlEdit').textContent = wlEdit ? 'Done' : 'Edit';
  $('#wlEdit').classList.toggle('on', wlEdit);
  $('#wlDel').disabled = WL.lists.length < 2;
  const info = ds.demo ? 'Demo prices. Add your free keys in Settings for real quotes.' : !S.fh ? 'Add a free Finnhub key in Settings to see live prices here.' : '';
  $('#wlInfo').textContent = info + (L.items.length ? ` ${L.items.length}/25 tickers` : '');
  if (!L.items.length) { $('#wlRows').innerHTML = '<div class="empty">This list is empty. Add a ticker above.</div>'; return; }
  $('#wlRows').innerHTML = L.items.map((it, k) => {
    const q = quotes.get(it.s);
    const cls = q && q.chg != null ? (q.chg >= 0 ? 'up' : 'down') : '';
    const right = wlEdit
      ? `<div class="ed"><button data-mv="-1" data-k="${k}" aria-label="Move up">↑</button><button data-mv="1" data-k="${k}" aria-label="Move down">↓</button><button data-rm="${k}" aria-label="Remove" style="color:var(--down)">✕</button></div>`
      : `<div class="ch num ${cls}">${q && q.price != null ? `${q.chg >= 0 ? '+' : ''}${q.chg.toFixed(2)}<div>${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%</div>` : q && q.missing ? '<span class="muted small">no quote</span>' : ''}</div>`;
    return `<div class="row" data-s="${esc(it.s)}"><div><div class="s">${esc(it.s)}</div><div class="n">${esc(it.n || '')}</div></div><div class="px num">${wlEdit ? '' : q && q.price != null ? q.price.toFixed(q.price < 1 ? 4 : 2) : '—'}</div>${right}</div>`;
  }).join('');
}
function updateWLRow(sym) {
  const row = document.querySelector(`#wlRows .row[data-s="${CSS.escape(sym)}"]`), q = quotes.get(sym);
  if (!row || !q || q.price == null) return;
  const cls = q.chg >= 0 ? 'up' : 'down';
  row.querySelector('.px').textContent = q.price.toFixed(q.price < 1 ? 4 : 2);
  const ch = row.querySelector('.ch');
  if (ch) { ch.className = 'ch num ' + cls; ch.innerHTML = `${q.chg >= 0 ? '+' : ''}${q.chg.toFixed(2)}<div>${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%</div>`; }
}
async function refreshQuotes() {
  clearTimeout(wlTimer);
  if (screen !== 'wl') return;
  if (!S.fh && !ds.demo) { renderWL(); return; }
  const L = curList(), syms = L.items.map(i => i.s);
  ds.fhLimit.drop(() => true);
  await Promise.all(syms.map(s => ds.quote(s).then(q => { if (q) { quotes.set(s, q); if (q.price && !q.demo) trading.setPx(s, q.price, q.t ? q.t * 1000 : Date.now(), 'quote'); if (screen === 'wl' && !wlEdit) renderWL(); } }).catch(() => {})));
  if (screen === 'wl') wlTimer = setTimeout(refreshQuotes, !marketOpen() ? 120000 : live.flowing ? 300000 : 30000);
}
$('#wlTabs').onclick = e => { const b = e.target.closest('[data-l]'); if (b) { WL.cur = b.dataset.l; saveWL(); renderWL(); refreshQuotes(); liveSubs(); } };
$('#wlNew').onclick = async () => {
  if (WL.lists.length >= 20) return toast('You can have up to 20 watchlists');
  const n = await askText('New watchlist', '', 'Name');
  if (!n) return;
  const l = { id: uid(), name: n.slice(0, 30), items: [] };
  WL.lists.push(l); WL.cur = l.id; saveWL(); renderWL();
};
$('#wlRen').onclick = async () => { const L = curList(); const n = await askText('Rename watchlist', L.name, 'Name'); if (n) { L.name = n.slice(0, 30); saveWL(); renderWL(); } };
$('#wlDel').onclick = async () => {
  const L = curList(); if (WL.lists.length < 2) return;
  if (await confirmBox(`Delete the watchlist "${L.name}"?`, 'Delete')) { WL.lists = WL.lists.filter(l => l !== L); WL.cur = WL.lists[0].id; saveWL(); renderWL(); refreshQuotes(); }
};
$('#wlEdit').onclick = () => { wlEdit = !wlEdit; renderWL(); };
$('#wlRows').onclick = e => {
  const L = curList();
  const mv = e.target.closest('[data-mv]'), rm = e.target.closest('[data-rm]');
  if (mv) { const k = +mv.dataset.k, j = k + +mv.dataset.mv; if (j >= 0 && j < L.items.length) { [L.items[k], L.items[j]] = [L.items[j], L.items[k]]; saveWL(); renderWL(); } return; }
  if (rm) { L.items.splice(+rm.dataset.rm, 1); saveWL(); renderWL(); return; }
  const row = e.target.closest('.row');
  if (row && !wlEdit) { const it = L.items.find(i => i.s === row.dataset.s); show('chart'); if (row.dataset.s !== S.sym) setSymbol(row.dataset.s, it && it.n); }
};
function addTicker(sym, name) {
  const L = curList();
  sym = sym.trim().toUpperCase();
  if (!/^[A-Z][A-Z.\-]{0,9}$/.test(sym)) return toast('That doesn\'t look like a ticker');
  if (L.items.some(i => i.s === sym)) return toast(sym + ' is already in this list');
  if (L.items.length >= 25) return toast('A watchlist can hold up to 25 tickers');
  L.items.push({ s: sym, n: name || '' }); saveWL(); liveSubs();
  $('#wlInput').value = ''; $('#wlSugg').hidden = true;
  renderWL(); refreshQuotes();
}
let wlQ = 0, wlT;
$('#wlInput').oninput = () => {
  const v = $('#wlInput').value.trim(), my = ++wlQ, box = $('#wlSugg');
  clearTimeout(wlT);
  if (!v) { box.hidden = true; return; }
  wlT = setTimeout(async () => {
    let res = [];
    try { res = await ds.search(v); } catch {}
    if (my !== wlQ) return;
    box.innerHTML = resultRows(res.slice(0, 8));
    box.hidden = !res.length;
  }, 300);
};
$('#wlSugg').onclick = e => { const r = e.target.closest('.res'); if (r) addTicker(r.dataset.s, r.dataset.n); };
$('#wlAdd').onsubmit = e => { e.preventDefault(); const v = $('#wlInput').value.trim(); if (v) addTicker(v); };

// ---------------- navigation ----------------
let screen = 'chart';
function show(s) {
  screen = s;
  $('#chartScreen').hidden = s !== 'chart';
  $('#wlScreen').hidden = s !== 'wl';
  $('#trScreen').hidden = s !== 'trades';
  $('#idScreen').hidden = s !== 'ideas';
  $('#trBtn span').textContent = s === 'trades' ? 'Back to chart' : 'Trades';
  $('#idBtn span').textContent = s === 'ideas' ? 'Back to chart' : 'Ideas';
  if (s === 'ideas') ideas.show();
  if (s === 'trades') { trading.render(); pollPositions(true); }
  $('#wlBtn span').textContent = s === 'wl' ? 'Back to chart' : 'Watchlists';
  $('#wlBtn').title = s === 'wl' ? 'Back to chart' : 'Watchlists';
  document.querySelectorAll('#bottom [data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === s || (b.dataset.nav === 'draw' && s === 'chart' && $('#chartScreen').classList.contains('drawing'))));
  document.querySelectorAll('#bottom [data-nav=chart]').forEach(b => b.classList.toggle('on', s === 'chart' && !$('#chartScreen').classList.contains('drawing')));
  liveSubs();
  if (s === 'wl') { renderWL(); refreshQuotes(); }
  else { clearTimeout(wlTimer); if (ctrl.bars.length && Date.now() - lastLoad > 60000 && !ds.demo) load(false); }
}
$('#wlBtn').onclick = () => show(screen === 'wl' ? 'chart' : 'wl');
$('#trBtn').onclick = () => show(screen === 'trades' ? 'chart' : 'trades');
$('#idBtn').onclick = () => show(screen === 'ideas' ? 'chart' : 'ideas');
$('#tradeFab').onclick = () => trading.ticket('long');
$('#bottom').onclick = e => {
  const b = e.target.closest('[data-nav]'); if (!b) return;
  const n = b.dataset.nav;
  if (n === 'chart') { $('#chartScreen').classList.remove('drawing'); setTool(null); show('chart'); }
  if (n === 'wl') show('wl');
  if (n === 'trades') show('trades');
  if (n === 'ideas') show('ideas');
  if (n === 'ind') openIndicators();
  if (n === 'set') openSettings();
  if (n === 'draw') { const on = !$('#chartScreen').classList.contains('drawing') || screen !== 'chart'; $('#chartScreen').classList.toggle('drawing', on); if (!on) setTool(null); show('chart'); }
};

// keyboard shortcuts (desktop)
document.addEventListener('keydown', e => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if (e.key === 'Escape') { if (!$('#sheet').hidden) return closeSheet(); setTool(null); dc.select(null); return; }
  if (typing || !$('#sheet').hidden) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && drLayer.selected) { snapshot(); drLayer.items = drLayer.items.filter(x => x !== drLayer.selected); drLayer.selected = null; onSelect(null); saveDrawings(); drLayer.redraw(); e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { undo(); e.preventDefault(); return; }
  if (screen === 'chart' && !e.ctrlKey && !e.metaKey && !e.altKey && /^[a-zA-Z]$/.test(e.key)) { e.preventDefault(); openSearch(e.key.toUpperCase()); }
});

// ---------------- full screen / landscape ----------------
{
  const root = document.documentElement, fs = $('#fsBtn');
  const canFs = !!(root.requestFullscreen || root.webkitRequestFullscreen);
  const isFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const paint = () => { fs.innerHTML = icon(isFs() ? 'shrink' : 'expand'); fs.title = isFs() ? 'Exit full screen' : 'Full screen (landscape on phones)'; };
  fs.hidden = !canFs;
  paint();
  fs.onclick = async () => {
    try {
      if (isFs()) { try { screen.orientation.unlock(); } catch {} await (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
      await (root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen());
      if (!matchMedia('(pointer: coarse)').matches) return; // computers: full screen only
      if (!screen.orientation || !screen.orientation.lock) return toast('This browser can\'t rotate the screen. Turn on auto-rotate and turn your phone sideways.');
      // give the browser a moment to finish entering full screen, then try to rotate
      await new Promise(r => setTimeout(r, 300));
      let err;
      for (const o of ['landscape', 'landscape-primary']) {
        try { await screen.orientation.lock(o); err = null; break; } catch (e) { err = e; }
      }
      if (err) toast(`Couldn't rotate (${err.name}: ${err.message}). Turn on auto-rotate and turn your phone sideways.`);
    } catch { toast('Full screen is not available in this browser'); }
  };
  document.addEventListener('fullscreenchange', paint);
  document.addEventListener('webkitfullscreenchange', paint);
}

// ---------------- paper trading ----------------
const trading = initTrading({
  $, esc, store, openSheet, closeSheet, confirmBox, toast, askText, LC, candle,
  syncSoon: () => syncSoon(),
  getSym: () => S.sym,
  getBars: () => ctrl.bars,
  theme: () => ctrl.theme,
  nyOff: () => nyOff,
  onChange: () => liveSubs(),
  openChart: sym => { show('chart'); if (sym !== S.sym) setSymbol(sym); },
  showTrades: () => show('trades'),
  fetchPx: sym => { if (!S.fh || ds.demo) return; ds.quote(sym).then(q => { if (q && q.price) trading.setPx(sym, q.price, q.t ? q.t * 1000 : Date.now(), 'quote'); }).catch(() => {}); },
});
const ideas = initIdeas({ $, esc, store, toast, openSheet, trading, openChart: sym => { show('chart'); if (sym !== S.sym) setSymbol(sym); } });
// prices for open positions that are not on the chart (stop loss / take profit need them)
let lastPosPoll = 0;
async function pollPositions(force) {
  if (!S.fh || ds.demo || document.hidden) return;
  const every = !marketOpen() ? 600e3 : live.flowing ? 300e3 : 30e3;
  if (!force && Date.now() - lastPosPoll < every) return;
  lastPosPoll = Date.now();
  for (const sym of trading.openSymbols()) {
    try { const q = await ds.quote(sym); if (q && q.price) trading.setPx(sym, q.price, q.t ? q.t * 1000 : Date.now(), 'quote'); } catch {}
  }
  trading.render();
}
setInterval(() => pollPositions(false), 15000);
// once per start: check stops against 5-minute candles for positions not on the chart,
// so a stop or target hit while the app was closed is recorded
async function catchUpStops() {
  if (ds.demo) return;
  for (const sym of trading.openSymbols().filter(s => s !== S.sym).slice(0, 5)) {
    try { const bars = await ds.candles(sym, tfById('5m')); trading.checkBars(sym, bars, 300); } catch {}
  }
}

// ---------------- sync between devices (GitHub Gist) ----------------
const sync = new GistSync({
  getToken: () => S.gh,
  store,
  busy: () => !!dc.act,
  getLocal: () => {
    const drawings = {};
    for (const k of store.keys()) if (k.startsWith('dr.')) for (const d of store.get(k, [])) if (d && d.id) drawings[d.id] = { sym: k.slice(3), d };
    return {
      // each list's name, and each symbol in it, sync on their own, so changes on two devices both survive
      lists: Object.fromEntries(WL.lists.map(l => [l.id, { name: l.name }])),
      wlItems: Object.fromEntries(WL.lists.flatMap(l => l.items.map((it, o) => [l.id + '|' + it.s, { n: it.n || '', o }]))),
      listOrder: WL.lists.map(l => l.id),
      inds: INDS,
      recent: S.recent,
      drawings,
      ...trading.syncGet(),
    };
  },
  applyLocal: m => {
    // watchlists
    const alive = Object.entries(m.lists).filter(([, l]) => !l.del);
    const order = (m.listOrder?.v || []).filter(id => m.lists[id] && !m.lists[id].del);
    const rest = alive.map(([id]) => id).filter(id => !order.includes(id)).sort((a, b) => m.lists[a].t - m.lists[b].t);
    const byList = {};
    for (const [k, x] of Object.entries(m.wlItems || {})) if (!x.del) { const i = k.indexOf('|'); (byList[k.slice(0, i)] ||= []).push({ s: k.slice(i + 1), n: x.n, o: x.o }); }
    // older data kept the symbols inside the list itself
    const itemsOf = id => byList[id] ? byList[id].sort((a, b) => a.o - b.o || a.s.localeCompare(b.s)).map(({ s, n }) => ({ s, n }))
      : m.lists[id].items && !Object.keys(m.wlItems || {}).some(k => k.startsWith(id + '|')) ? m.lists[id].items : [];
    WL.lists = [...order, ...rest].map(id => ({ id, name: m.lists[id].name, items: itemsOf(id) }));
    if (!WL.lists.length) WL.lists = [{ id: uid(), name: 'My list', items: [] }];
    if (!WL.lists.some(l => l.id === WL.cur)) WL.cur = WL.lists[0].id;
    store.set('wl', WL);
    // indicators
    if (m.inds && JSON.stringify(m.inds.v) !== JSON.stringify(INDS)) { INDS = m.inds.v; store.set('inds', INDS); buildIndicators(); }
    // recent symbols
    if (m.recent) { S.recent = m.recent.v || []; store.set('settings', S); }
    // drawings, grouped by symbol
    const by = {};
    for (const x of Object.values(m.drawings)) if (!x.del && x.sym && x.d) (by[x.sym] ||= []).push(x.d);
    for (const k of store.keys()) if (k.startsWith('dr.') && !by[k.slice(3)]) store.del(k);
    for (const [sym, list] of Object.entries(by)) store.set('dr.' + sym, list);
    const mineNow = by[S.sym] || [];
    if (JSON.stringify(mineNow) !== JSON.stringify(clean(drLayer.items))) {
      const selId = drLayer.selected && drLayer.selected.id;
      drLayer.items = mineNow.map(d => ({ ...d }));
      drLayer.selected = drLayer.items.find(d => d.id === selId) || null;
      onSelect(drLayer.selected);
      drLayer.redraw();
    }
    trading.syncSet(m.trades || {}, m.acct && m.acct.v, m.strats);
    if (screen === 'wl') renderWL();
    liveSubs();
    toast('Updated from your other device');
  },
  onStatus: (s, msg) => {
    const box = document.querySelector('#syncBox');
    if (box) renderSyncBox(box);
    if (s === 'error' && msg !== lastSyncErr) toast('Sync: ' + msg);
    lastSyncErr = s === 'error' ? msg : '';
  },
});
let lastSyncErr = '', syncT;
syncSoon = () => { if (!sync.on) return; clearTimeout(syncT); syncT = setTimeout(() => sync.sync(), 4000); };
setInterval(() => { if (sync.on && !document.hidden) sync.sync(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && sync.on) sync.sync(); });

const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=CandleDesk%20sync';
function renderSyncBox(box) {
  if (!S.gh) {
    box.innerHTML = `
      <p class="small muted">Keep watchlists, drawings and indicators the same on your phone and PC. Data is saved in a secret file (a Gist) in your GitHub account. API keys and the theme stay on each device.</p>
      <ol class="small steps">
        <li>Open <a href="${TOKEN_URL}" target="_blank" rel="noopener">GitHub: new token</a>. The name and the <b>gist</b> permission are already filled in.</li>
        <li>Set <b>Expiration</b> to <b>No expiration</b> (or the longest you like), scroll down and click <b>Generate token</b>.</li>
        <li>Copy the token (starts with <code>ghp_</code>) and paste it below.</li>
        <li>On your other device, paste the <b>same token</b> here.</li>
      </ol>
      <p class="small muted">Connect the device with your main data first. When a second device connects, the online copy wins where both have the same item; items only on that device are added.</p>
      <form id="ghF" class="btnRow"><input id="ghI" placeholder="Paste GitHub token" autocomplete="off" spellcheck="false" style="flex:1;font-size:16px;padding:9px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);min-height:42px"><button class="btn primary">Connect</button></form>`;
    box.querySelector('#ghF').onsubmit = async e => {
      e.preventDefault();
      const tok = box.querySelector('#ghI').value.trim();
      if (!tok) return;
      const btn = box.querySelector('#ghF button'); btn.disabled = true; btn.textContent = 'Connecting…';
      S.gh = tok;
      try {
        const login = await sync.connect();
        store.set('settings', S);
        await sync.sync();
        toast(store.get('sync.err', null) ? 'Sync: ' + store.get('sync.err') : `Sync on, connected as ${login}`);
      } catch (err) {
        S.gh = ''; store.set('settings', S);
        toast('Could not connect: ' + err.message);
      }
      renderSyncBox(box);
    };
    return;
  }
  const last = store.get('sync.last', 0), err = store.get('sync.err', null);
  box.innerHTML = `
    <p class="small">${err ? `<span style="color:var(--down)">Sync problem: ${esc(err)}</span>` : `<span class="up">●</span> Sync on`} · GitHub account <b>${esc(store.get('sync.login', ''))}</b>${last ? ` · last synced ${new Date(last).toLocaleTimeString()}` : ''}</p>
    <div class="btnRow"><button class="btn" id="syncNow">Sync now</button><button class="btn danger" id="syncOff">Disconnect</button></div>`;
  box.querySelector('#syncNow').onclick = async () => { await sync.sync(); toast(store.get('sync.err', null) ? 'Sync: ' + store.get('sync.err') : 'Synced'); renderSyncBox(box); };
  box.querySelector('#syncOff').onclick = async () => {
    if (!(await confirmBox('Stop syncing on this device? Your data stays here and in your GitHub account.', 'Disconnect'))) return openSettings();
    S.gh = ''; store.set('settings', S);
    for (const k of ['sync.gist', 'sync.shadow', 'sync.last', 'sync.err', 'sync.login']) store.del(k);
    openSettings();
  };
}

// ---------------- start ----------------
applyTheme();
liveSubs();
liveCheck();
renderTfs();
renderTools();
buildIndicators();
loadDrawings();
updateHeader();
load(true);
if (sync.on) sync.sync();
setTimeout(() => { catchUpStops(); pollPositions(true); }, 4000);

// ---------------- updates ----------------
// Installed apps and browsers can keep running an old copy of the code for a long time.
// Check the published page now and then; when it has a newer version, switch to it while nothing is being edited.
const MY_V = new URL(import.meta.url).searchParams.get('v');
async function checkUpdate() {
  if (!MY_V || document.hidden) return;
  try {
    const html = await (await fetch('index.html?check=' + Date.now(), { cache: 'no-store' })).text();
    const v = (html.match(/js\/app\.js\?v=(\w+)/) || [])[1];
    if (!v || v === MY_V || sessionStorage.getItem('cd.upd') === v) return;
    if (!$('#sheet').hidden || dc.act) return setTimeout(checkUpdate, 60000); // wait until the person is done
    sessionStorage.setItem('cd.upd', v); // try each version once per session, so it can never loop
    if (sync.on) await sync.sync().catch(() => {});
    location.replace(location.pathname + '?v=' + v + location.hash);
  } catch {}
}
setTimeout(checkUpdate, 3000);
setInterval(checkUpdate, 30 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
