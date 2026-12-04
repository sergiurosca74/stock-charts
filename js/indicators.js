// Indicator math. Every function returns arrays aligned with the input bars
// (null where the indicator has no value yet).

export function sma(vals, n) {
  const out = new Array(vals.length).fill(null);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= n) sum -= vals[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// EMA that tolerates leading nulls (used for the MACD signal line).
export function ema(vals, n) {
  const out = new Array(vals.length).fill(null);
  const k = 2 / (n + 1);
  let start = vals.findIndex(v => v != null);
  if (start < 0 || vals.length - start < n) return out;
  let seed = 0;
  for (let i = start; i < start + n; i++) seed += vals[i];
  let prev = seed / n;
  out[start + n - 1] = prev;
  for (let i = start + n; i < vals.length; i++) {
    prev = vals[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function bollinger(closes, n, mult) {
  const mid = sma(closes, n);
  const up = new Array(closes.length).fill(null);
  const lo = new Array(closes.length).fill(null);
  for (let i = n - 1; i < closes.length; i++) {
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n);
    up[i] = mid[i] + mult * sd;
    lo[i] = mid[i] - mult * sd;
  }
  return { mid, up, lo };
}

// Wilder's RSI.
export function rsi(closes, n) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function macd(closes, fast, slow, signal) {
  const f = ema(closes, fast), s = ema(closes, slow);
  const line = closes.map((_, i) => (f[i] != null && s[i] != null ? f[i] - s[i] : null));
  const sig = ema(line, signal);
  const hist = line.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null));
  return { line, sig, hist };
}

// Session VWAP: resets at the start of each trading day.
// Bar times are exchange wall-clock seconds, so the day is floor(t / 86400).
export function vwap(bars) {
  const out = new Array(bars.length).fill(null);
  let day = -1, pv = 0, vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const d = Math.floor(b.time / 86400);
    if (d !== day) { day = d; pv = 0; vol = 0; }
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume;
    vol += b.volume;
    out[i] = vol > 0 ? pv / vol : tp;
  }
  return out;
}

// Volume profile over bars[from..to]. Each bar's volume is spread evenly
// across its high-low range. Returns rows bottom-to-top.
export function volumeProfile(bars, from, to, rows, vaPct) {
  from = Math.max(0, Math.floor(from));
  to = Math.min(bars.length - 1, Math.ceil(to));
  if (to - from < 1) return null;
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i <= to; i++) {
    if (bars[i].low < lo) lo = bars[i].low;
    if (bars[i].high > hi) hi = bars[i].high;
  }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / rows;
  const bins = Array.from({ length: rows }, (_, k) => ({ lo: lo + k * step, hi: lo + (k + 1) * step, up: 0, down: 0, vol: 0 }));
  for (let i = from; i <= to; i++) {
    const b = bars[i];
    if (!b.volume) continue;
    const isUp = b.close >= b.open;
    const range = b.high - b.low;
    const k0 = Math.max(0, Math.min(rows - 1, Math.floor((b.low - lo) / step)));
    const k1 = Math.max(0, Math.min(rows - 1, Math.floor((b.high - lo) / step)));
    for (let k = k0; k <= k1; k++) {
      let share;
      if (range <= 0) share = 1 / (k1 - k0 + 1);
      else share = (Math.min(b.high, bins[k].hi) - Math.max(b.low, bins[k].lo)) / range;
      if (share <= 0) continue;
      const v = b.volume * share;
      bins[k].vol += v;
      if (isUp) bins[k].up += v; else bins[k].down += v;
    }
  }
  let poc = 0, total = 0;
  bins.forEach((b, k) => { total += b.vol; if (b.vol > bins[poc].vol) poc = k; });
  if (total <= 0) return null;
  // Value area: grow from the POC toward the bigger neighbour until vaPct is covered.
  let a = poc, z = poc, acc = bins[poc].vol;
  while (acc < total * vaPct && (a > 0 || z < rows - 1)) {
    const below = a > 0 ? bins[a - 1].vol : -1;
    const above = z < rows - 1 ? bins[z + 1].vol : -1;
    if (above >= below) { z++; acc += bins[z].vol; } else { a--; acc += bins[a].vol; }
  }
  return { bins, poc, vaLo: a, vaHi: z, max: bins[poc].vol };
}

// Catalogue used by the UI.
export const IND_TYPES = {
  sma:  { name: 'SMA', full: 'Simple moving average', multi: true, params: [['length', 'Length', 20]], color: '#f59e0b' },
  ema:  { name: 'EMA', full: 'Exponential moving average', multi: true, params: [['length', 'Length', 21]], color: '#3b82f6' },
  bb:   { name: 'BB', full: 'Bollinger Bands', multi: true, params: [['length', 'Length', 20], ['mult', 'Std dev', 2]], color: '#a855f7' },
  vwap: { name: 'VWAP', full: 'VWAP (intraday, resets daily)', params: [], color: '#ec4899' },
  vol:  { name: 'Volume', full: 'Volume bars', params: [], color: '#64748b' },
  vp:   { name: 'Vol profile', full: 'Volume profile (visible range)', params: [['rows', 'Rows', 32], ['va', 'Value area %', 70]], color: '#38bdf8' },
  rsi:  { name: 'RSI', full: 'Relative strength index', params: [['length', 'Length', 14], ['ob', 'Overbought', 70], ['os', 'Oversold', 30]], color: '#8b5cf6', pane: true },
  macd: { name: 'MACD', full: 'MACD', params: [['fast', 'Fast', 12], ['slow', 'Slow', 26], ['signal', 'Signal', 9]], color: '#0ea5e9', pane: true },
};
