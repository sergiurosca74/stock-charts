// Market data: Twelve Data for candles, Finnhub for watchlist quotes and search.
// Without keys everything falls back to clearly-labelled demo data.

const TD = 'https://api.twelvedata.com';
const FH = 'https://finnhub.io/api/v1';

export const TFS = [
  { id: '1m', td: '1min', sec: 60, intra: true },
  { id: '5m', td: '5min', sec: 300, intra: true },
  { id: '15m', td: '15min', sec: 900, intra: true },
  { id: '30m', td: '30min', sec: 1800, intra: true },
  { id: '1h', td: '1h', sec: 3600, intra: true },
  { id: '4h', td: '4h', sec: 14400, intra: true },
  { id: '1D', td: '1day', sec: 86400, intra: false },
  { id: '1W', td: '1week', sec: 604800, intra: false },
];
export const tfById = id => TFS.find(t => t.id === id) || TFS[6];

// ---- rate limiter (requests per rolling minute) ----
class Limiter {
  constructor(perMin, onWait) { this.n = perMin; this.stamps = []; this.q = []; this.timer = null; this.pauseUntil = 0; this.onWait = onWait; }
  run(fn, front = false) {
    return new Promise((res, rej) => { front ? this.q.unshift({ fn, res, rej }) : this.q.push({ fn, res, rej }); this.pump(); });
  }
  pause(ms) { this.pauseUntil = Date.now() + ms; }
  drop(pred) { this.q = this.q.filter(j => { if (pred(j)) { j.rej(new Error('cancelled')); return false; } return true; }); }
  pump() {
    if (this.timer || !this.q.length) return;
    const now = Date.now();
    this.stamps = this.stamps.filter(t => now - t < 60000);
    let wait = 0;
    if (now < this.pauseUntil) wait = this.pauseUntil - now;
    else if (this.stamps.length >= this.n) wait = 60000 - (now - this.stamps[0]) + 100;
    if (wait > 0) {
      this.onWait && this.onWait(wait);
      this.timer = setTimeout(() => { this.timer = null; this.pump(); }, wait);
      return;
    }
    this.onWait && this.onWait(0);
    const job = this.q.shift();
    this.stamps.push(now);
    job.fn().then(job.res, job.rej).finally(() => this.pump());
    if (this.q.length) this.pump();
  }
}

export class DataSource {
  constructor({ getKeys, onStatus }) {
    this.getKeys = getKeys;
    this.onStatus = onStatus || (() => {});
    this.tdLimit = new Limiter(7, ms => ms && this.onStatus(`Free data limit reached, waiting ${Math.ceil(ms / 1000)}s…`));
    this.fhLimit = new Limiter(50);
    this.cache = new Map(); // "SYM|tf" -> { bars, at }
  }
  get demo() { return !this.getKeys().td; }

  // ---- candles ----
  async candles(sym, tf, { fresh = false } = {}) {
    const key = `${sym}|${tf.id}`;
    this.mergeFrom = undefined;
    const hit = this.cache.get(key);
    if (this.demo) {
      if (!hit) this.cache.set(key, { bars: demoBars(sym, tf), at: Date.now() });
      return this.cache.get(key).bars;
    }
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && !fresh && age < 15000) return hit.bars;
    if (hit && age < 6 * 3600e3) {
      // incremental: only the last few bars
      const size = Math.min(5000, Math.ceil(age / 1000 / tf.sec) + 3);
      const add = await this.fetchTD(sym, tf, size);
      this.mergeFrom = add.length ? add[0].time : Infinity;
      hit.bars = mergeBars(hit.bars, add);
      hit.at = Date.now();
      return hit.bars;
    }
    const bars = await this.fetchTD(sym, tf, 3000);
    this.cache.set(key, { bars, at: Date.now() });
    return bars;
  }

  async fetchTD(sym, tf, size, retried = false) {
    const k = this.getKeys().td;
    const url = `${TD}/time_series?symbol=${encodeURIComponent(sym)}&interval=${tf.td}&outputsize=${size}&apikey=${encodeURIComponent(k)}`;
    const j = await this.tdLimit.run(() => getJSON(url));
    if (j.status === 'error' || !j.values) {
      if (j.code === 429 && !retried) {
        this.tdLimit.pause(61000);
        return this.fetchTD(sym, tf, size, true);
      }
      throw new Error(j.message || 'No data returned');
    }
    const bars = j.values.map(v => ({
      time: parseTime(v.datetime),
      open: +v.open, high: +v.high, low: +v.low, close: +v.close,
      volume: +(v.volume || 0),
    })).filter(b => isFinite(b.time) && isFinite(b.close));
    bars.sort((a, b) => a.time - b.time);
    return dedupe(bars);
  }

  // ---- quotes for the watchlist / header ----
  async quote(sym) {
    const k = this.getKeys().fh;
    if (!k) {
      if (!this.demo) return null;
      const b = demoBars(sym, tfById('1D'));
      const last = b[b.length - 1], prev = b[b.length - 2];
      return { price: last.close, chg: last.close - prev.close, pct: (last.close / prev.close - 1) * 100, demo: true };
    }
    const j = await this.fhLimit.run(() => getJSON(`${FH}/quote?symbol=${encodeURIComponent(sym)}&token=${encodeURIComponent(k)}`));
    if (j == null || j.c == null || (j.c === 0 && j.pc === 0)) return { missing: true };
    return { price: j.c, chg: j.d, pct: j.dp, prev: j.pc, t: j.t };
  }

  // ---- symbol search ----
  async search(q) {
    q = q.trim();
    if (!q) return [];
    const { fh, td } = this.getKeys();
    if (fh) {
      const j = await this.fhLimit.run(() => getJSON(`${FH}/search?q=${encodeURIComponent(q)}&exchange=US&token=${encodeURIComponent(fh)}`), true);
      return (j.result || [])
        .filter(r => !r.symbol.includes('.') || /^[A-Z]+\.[A-Z]$/.test(r.symbol))
        .slice(0, 30)
        .map(r => ({ symbol: r.symbol, name: r.description, type: r.type }));
    }
    if (td) {
      const j = await getJSON(`${TD}/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=40&apikey=${encodeURIComponent(td)}`);
      return (j.data || [])
        .filter(r => r.country === 'United States')
        .slice(0, 30)
        .map(r => ({ symbol: r.symbol, name: r.instrument_name, type: r.instrument_type, exch: r.exchange }));
    }
    const up = q.toUpperCase();
    return DEMO_SYMBOLS.filter(s => s[0].startsWith(up) || s[1].toUpperCase().includes(up))
      .map(s => ({ symbol: s[0], name: s[1], type: 'Demo' }));
  }
}

async function getJSON(url) {
  let r;
  try { r = await fetch(url); } catch { throw new Error('Network error, check your connection'); }
  if (r.status === 401 || r.status === 403) throw new Error('The data provider refused the API key. Check it in Settings.');
  if (r.status === 429) return { status: 'error', code: 429, message: 'Rate limit' };
  try { return await r.json(); } catch { throw new Error(`Unexpected reply from data provider (${r.status})`); }
}

// "2024-01-02 09:30:00" or "2024-01-02" in exchange time -> seconds,
// stored as if UTC so the chart shows New York wall-clock time.
function parseTime(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?/.exec(s);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000;
}

function dedupe(bars) {
  const out = [];
  for (const b of bars) {
    if (out.length && out[out.length - 1].time === b.time) out[out.length - 1] = b; else out.push(b);
  }
  return out;
}

// Replace old bars from add[0] onward with add, but keep newer bars that only
// the live feed has created so far (they get corrected on a later poll).
export function mergeBars(old, add) {
  if (!add.length) return old;
  const first = add[0].time, last = add[add.length - 1].time;
  let i = old.length;
  while (i > 0 && old[i - 1].time >= first) i--;
  return old.slice(0, i).concat(add, old.filter(b => b.time > last));
}

// New York wall-clock "now", as fake-UTC seconds (matches bar times).
export function nyNow() {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date()).reduce((o, x) => (o[x.type] = x.value, o), {});
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000;
}

// Seconds to add to a real UTC timestamp to get New York wall-clock seconds.
export function nyOffset() { return Math.round((nyNow() - Date.now() / 1000) / 60) * 60; }

// Is the US market (incl. a small margin) open now?
export function marketOpen() {
  const t = nyNow();
  const d = new Date(t * 1000);
  const wd = d.getUTCDay();
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return wd >= 1 && wd <= 5 && mins >= 9 * 60 + 25 && mins <= 16 * 60 + 10;
}

// ---- demo data ----
export const DEMO_SYMBOLS = [
  ['AAPL', 'Apple Inc'], ['MSFT', 'Microsoft Corp'], ['NVDA', 'NVIDIA Corp'], ['AMZN', 'Amazon.com Inc'],
  ['GOOGL', 'Alphabet Inc Class A'], ['META', 'Meta Platforms Inc'], ['TSLA', 'Tesla Inc'], ['AMD', 'Advanced Micro Devices'],
  ['NFLX', 'Netflix Inc'], ['JPM', 'JPMorgan Chase & Co'], ['SPY', 'SPDR S&P 500 ETF'], ['QQQ', 'Invesco QQQ Trust'],
];

function seeded(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1e6) / 1e6; };
}

function demoBars(sym, tf) {
  const rnd = seeded(sym + tf.id);
  const n = 800;
  const times = [];
  let t = Math.floor(nyNow() / tf.sec) * tf.sec;
  if (tf.id === '1W') { const d = new Date(t * 1000); t -= ((d.getUTCDay() + 6) % 7) * 86400; t = Math.floor(t / 86400) * 86400; }
  while (times.length < n) {
    const d = new Date(t * 1000), wd = d.getUTCDay();
    const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
    const ok = tf.intra ? wd >= 1 && wd <= 5 && mins >= 570 && mins < 960 : tf.id === '1W' || (wd >= 1 && wd <= 5);
    if (ok) times.push(t);
    t -= tf.intra ? tf.sec : (tf.id === '1W' ? 604800 : 86400);
  }
  times.reverse();
  let px = 50 + rnd() * 400;
  const vol = tf.sec <= 900 ? 0.0025 : tf.sec <= 14400 ? 0.006 : 0.018;
  const baseV = 2e5 * Math.sqrt(tf.sec / 60) * (1 + rnd() * 4);
  let drift = 0;
  return times.map(time => {
    if (rnd() < 0.03) drift = (rnd() - 0.5) * vol * 0.6;
    const o = px;
    const c = Math.max(1, o * (1 + drift + (rnd() - 0.5) * 2 * vol));
    const h = Math.max(o, c) * (1 + rnd() * vol * 0.8);
    const l = Math.min(o, c) * (1 - rnd() * vol * 0.8);
    px = c;
    const r2 = (v) => Math.round(v * 100) / 100;
    return { time, open: r2(o), high: r2(h), low: r2(l), close: r2(c), volume: Math.round(baseV * (0.4 + rnd() * 1.6 + Math.abs(c - o) / o / vol)) };
  });
}
