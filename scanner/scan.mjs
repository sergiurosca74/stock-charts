// Nightly scanner: daily candles for S&P 500 + Nasdaq 100 + S&P 400 → ideas, waiting list, CSV files.
// Runs on GitHub Actions (see .github/workflows/scan.yml). Results go to the "agent-data" branch,
// which the app reads.
//
//   node scanner/scan.mjs [--out dir] [--mock]
// Environment: ALPACA_KEY, ALPACA_SECRET (required unless --mock), FINNHUB_KEY (optional, earnings dates)

import fs from 'node:fs';
import path from 'node:path';
import { RULES, SETUPS, metrics, evaluate, r2, sma, ema, addBusinessDays, businessDaysBetween } from './lib.mjs';
import { loadUniverse } from './universe.mjs';
import { AP, simDay, unreal, summarize, groupStats, scoreBucket, capGroup } from './sim.mjs';

const args = process.argv.slice(2);
const OUT = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'out';
const MOCK = args.includes('--mock');
const started = Date.now();
const logs = [];
const log = m => { const s = `[${((Date.now() - started) / 1000).toFixed(0)}s] ${m}`; console.log(s); logs.push(s); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch { return d; } };
const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true }); fs.writeFileSync(path.join(OUT, f), s); };

// New York date and minutes now
function nyNow() {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date()).reduce((o, x) => (o[x.type] = x.value, o), {});
  return { date: `${p.year}-${p.month}-${p.day}`, mins: +p.hour * 60 + +p.minute };
}

// ---------------- data: Alpaca ----------------
const AK = process.env.ALPACA_KEY, AS = process.env.ALPACA_SECRET;
async function alpaca(url) {
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(url, { headers: { 'APCA-API-KEY-ID': AK, 'APCA-API-SECRET-KEY': AS, Accept: 'application/json' } }); }
    catch (e) { if (i < 4) { await sleep(2000 * (i + 1)); continue; } throw e; }
    if (r.status === 429 || r.status >= 500) { if (i < 5) { await sleep(3000 * (i + 1)); continue; } }
    const text = await r.text();
    if (!r.ok) { const e = new Error(`Alpaca ${r.status}: ${text.slice(0, 200)}`); e.status = r.status; throw e; }
    return JSON.parse(text);
  }
}
let feed = 'sip';
async function alpacaBars(symbols, start) {
  const out = {};
  for (let i = 0; i < symbols.length; i += 100) {
    const batch = symbols.slice(i, i + 100);
    let token = null;
    do {
      const q = new URLSearchParams({ symbols: batch.join(','), timeframe: '1Day', start, limit: '10000', adjustment: 'all', feed });
      if (token) q.set('page_token', token);
      let j;
      try { j = await alpaca('https://data.alpaca.markets/v2/stocks/bars?' + q); }
      catch (e) {
        if (e.status === 403 && feed === 'sip') { feed = 'iex'; log('Full-market (SIP) data refused, using IEX data: volumes will be much lower than the real totals'); continue; }
        throw e;
      }
      for (const [sym, bars] of Object.entries(j.bars || {})) (out[sym] ||= []).push(...bars.map(b => ({ d: b.t.slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })));
      token = j.next_page_token;
    } while (token);
    log(`candles ${Math.min(i + 100, symbols.length)}/${symbols.length}`);
  }
  return out;
}
async function alpacaAssets() {
  const list = await alpaca('https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity');
  return new Map(list.map(a => [a.symbol, a]));
}

// ---------------- data: Finnhub earnings ----------------
async function earnings(from, days) {
  const key = process.env.FINNHUB_KEY;
  if (!key) return null;
  const map = new Map();
  const d0 = new Date(from + 'T12:00:00Z');
  for (let k = 0; k < days; k += 7) {
    const a = new Date(d0.getTime() + k * 864e5).toISOString().slice(0, 10), b = new Date(d0.getTime() + (k + 6) * 864e5).toISOString().slice(0, 10);
    try {
      const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${a}&to=${b}&token=${key}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      for (const e of j.earningsCalendar || []) if (e.symbol && e.date && (!map.has(e.symbol) || e.date < map.get(e.symbol))) map.set(e.symbol, e.date);
    } catch (e) { log('Earnings calendar ' + a + ': ' + e.message); }
    await sleep(1100);
  }
  log(`earnings dates: ${map.size}`);
  return map;
}

// ---------------- mock data (for testing without keys) ----------------
function mockData() {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sectors = ['Information Technology', 'Health Care', 'Financials', 'Industrials', 'Energy', 'Consumer Discretionary', 'Utilities'];
  const list = [];
  for (let i = 0; i < 260; i++) {
    const sym = 'T' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26) % 26) + (i >= 676 ? i : '');
    list.push({ sym, name: `Test Company ${i}`, sector: sectors[i % sectors.length], idx: [i < 180 ? 'S&P 500' : 'S&P 400', ...(i % 5 === 0 ? ['Nasdaq 100'] : [])] });
  }
  const days = []; const d = new Date("2025-05-01T12:00:00Z");
  while (days.length < 360) { const w = d.getUTCDay(); if (w > 0 && w < 6) days.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  const bars = {};
  for (const s of [...list.map(x => x.sym), 'SPY']) {
    let p = 20 + rnd() * 300, drift = (rnd() - 0.45) * 0.004, vol = 0.01 + rnd() * 0.02, base = 1e6 + rnd() * 2e7;
    bars[s] = days.map((day, i) => {
      if (i % 60 === 0) drift = (rnd() - 0.45) * 0.004;
      const o = p * (1 + (rnd() - 0.5) * vol * 0.5);
      const c = o * (1 + drift + (rnd() - 0.5) * vol * 2);
      const h = Math.max(o, c) * (1 + rnd() * vol), l = Math.min(o, c) * (1 - rnd() * vol);
      p = c;
      return { d: day, o, h, l, c, v: Math.round(base * (0.5 + rnd() * (rnd() < 0.05 ? 4 : 1.2))) };
    });
    // MOCK_CUT=n drops the last n days, to replay several "nights" in a row when testing
    if (process.env.MOCK_CUT) bars[s] = bars[s].slice(0, bars[s].length - +process.env.MOCK_CUT);
  }
  const assets = new Map(list.map((x, i) => [x.sym, { symbol: x.sym, name: x.name, shortable: true, easy_to_borrow: i % 9 !== 0 }]));
  const earn = new Map(list.filter((_, i) => i % 11 === 0).map((x, i) => [x.sym, addBusinessDays(days[days.length - 1], 1 + (i % 15))]));
  return { list, bars, assets, earn };
}

// ---------------- main ----------------
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const state = readJson('state.json', { v: 1, watch: {}, expired: {}, universe: null });
  const tracker = readJson('tracker.json', { lastDate: null, trades: [] });
  const ap = readJson('autopilot.json', null) || { start: AP.start, lastDate: null, trades: [], equity: [] };
  const live = t => t.status === 'pending' || t.status === 'open';
  const extraSyms = [...new Set([...tracker.trades, ...ap.trades].filter(live).map(t => t.sym))];
  const problems = [];

  let list, bars, assets = null, earn = null;
  if (MOCK) {
    ({ list, bars, assets, earn } = mockData());
    log(`mock universe: ${list.length}`);
  } else {
    if (!AK || !AS) throw new Error('ALPACA_KEY and ALPACA_SECRET are not set (GitHub: Settings → Secrets and variables → Actions)');
    const u = await loadUniverse(state.universe, log);
    problems.push(...u.problems);
    list = u.list;
    if (list.length < 300) throw new Error(`Stock list too small (${list.length}); stopping so a bad list doesn't replace good results`);
    state.universe = { date: new Date().toISOString().slice(0, 10), list };
    try { assets = await alpacaAssets(); log(`Alpaca assets: ${assets.size}`); } catch (e) { problems.push('Short availability not checked: ' + e.message); }
    const start = new Date(Date.now() - 520 * 864e5).toISOString().slice(0, 10);
    bars = await alpacaBars([...new Set([...list.map(x => x.sym), ...extraSyms, 'SPY'])], start);
  }

  // drop today's candle while the market day is not finished
  const now = nyNow();
  for (const b of Object.values(bars)) {
    b.sort((x, y) => x.d < y.d ? -1 : 1);
    if (!MOCK && b.length && b[b.length - 1].d === now.date && now.mins < 16 * 60 + 15) b.pop();
  }
  const spyBars = bars.SPY || [];
  const spy = metrics(spyBars);
  if (!spy) throw new Error('No SPY data');
  const asOf = spy.date;
  const regime = spy.close > spy.sma200 && spy.sma50 > spy.sma200 ? 'up' : spy.close < spy.sma200 && spy.sma50 < spy.sma200 ? 'down' : 'mixed';
  log(`as of ${asOf}, market ${regime}`);

  if (!MOCK) earn = await earnings(addBusinessDays(asOf, 0), 35);
  if (!earn) problems.push('Earnings dates not checked (add a FINNHUB_KEY secret)');

  // ---- evaluate every stock ----
  const ideas = [], watchAll = [], stats = { universe: list.length, noData: 0, stale: 0, illiquid: 0, scanned: 0, skippedEarnings: [], skippedShort: 0 };
  const lastBars = {}, fullBars = {};
  for (const x of list) {
    const b = bars[x.sym];
    if (!b || b.length < RULES.minBars) { stats.noData++; continue; }
    if (b[b.length - 1].d !== asOf) { stats.stale++; continue; }
    const m = metrics(b);
    if (!m) { stats.noData++; continue; }
    if (m.close < RULES.minPrice || m.dollarVol20 < RULES.minDollarVol) { stats.illiquid++; continue; }
    stats.scanned++;
    const a = assets?.get(x.sym);
    const shortable = assets ? !!(a && a.shortable && a.easy_to_borrow) : null;
    const ed = earn?.get(x.sym);
    const earnDays = ed && ed > asOf ? businessDaysBetween(asOf, ed) : null;
    const ctx = { regime, spy3m: spy.ret3m, shortable, earnDays, earnDate: ed || null, earnChecked: !!earn };
    const res = evaluate(m, ctx);
    if (shortable === false) stats.skippedShort++;
    const info = {
      sym: x.sym, name: x.name || a?.name || '', sector: x.sector || '', index: x.idx.join(' · '),
      earnings: ed && ed > asOf ? ed : '', earnDays, shortable,
    };
    const mm = Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' ? (Math.abs(v) >= 1e5 ? Math.round(v) : r2(v)) : v]));
    mm.rs3m = m.ret3m != null && spy.ret3m != null ? r2(m.ret3m - spy.ret3m) : null;
    let best = null;
    for (const i of res.ideas) if (!best || i.score > best.score) best = i;
    if (best) {
      if (earnDays != null && earnDays <= RULES.earningsSkipDays) stats.skippedEarnings.push(x.sym);
      else { ideas.push({ ...info, ...best, m: mm }); lastBars[x.sym] = b.slice(-60); fullBars[x.sym] = b; }
    }
    if (!best || (earnDays != null && earnDays <= RULES.earningsSkipDays)) {
      for (const w of res.watch) watchAll.push({ ...info, ...w, m: pick(mm) });
    }
  }
  log(`scanned ${stats.scanned} (no data ${stats.noData}, stale ${stats.stale}, illiquid ${stats.illiquid}); ideas ${ideas.length}, near-setups ${watchAll.length}`);

  // ---- waiting list memory ----
  const key = w => `${w.sym}|${w.side}|${w.setup}`;
  const changes = { triggered: [], expired: [], dropped: [] };
  const ideaSide = new Map(ideas.map(i => [i.sym + '|' + i.side, i]));
  const newWatch = {}, kept = [];
  // keep only one waiting entry per symbol: the best score
  const bestPerSym = new Map();
  for (const w of watchAll) { const o = bestPerSym.get(w.sym); if (!o || w.score > o.score) bestPerSym.set(w.sym, w); }
  for (const w of bestPerSym.values()) {
    const k = key(w);
    const exp = state.expired[k];
    if (exp && businessDaysBetween(exp, asOf) < RULES.watchCooldown) continue;
    const added = state.watch[k]?.added || asOf;
    const days = businessDaysBetween(added, asOf);
    if (days >= RULES.watchDays) { state.expired[k] = asOf; changes.expired.push({ sym: w.sym, side: w.side, setup: w.setup, added }); continue; }
    newWatch[k] = { sym: w.sym, side: w.side, setup: w.setup, added };
    kept.push({ ...w, added, days });
  }
  for (const [k, o] of Object.entries(state.watch)) {
    if (newWatch[k] || changes.expired.some(e => key(e) === k)) continue;
    const idea = ideaSide.get(o.sym + '|' + o.side);
    if (idea) { idea.fromWatch = { setup: o.setup, added: o.added }; changes.triggered.push({ ...o }); }
    else changes.dropped.push({ ...o });
  }
  for (const [k, d] of Object.entries(state.expired)) if (businessDaysBetween(d, asOf) > RULES.watchCooldown + 5) delete state.expired[k];
  state.watch = newWatch;

  ideas.sort((a, b) => b.score - a.score);
  kept.sort((a, b) => b.score - a.score);
  const topIdeas = ideas.slice(0, RULES.maxIdeas).map((x, i) => ({ rank: i + 1, ...x }));
  const topWatch = kept.slice(0, RULES.maxWatch);

  // ---- follow up earlier ideas and the autopilot account, one trading day at a time ----
  const days = spyBars.map(b => b.d);
  const byDate = {};
  const barOn = (sym, d) => (byDate[sym] ||= new Map((bars[sym] || []).map(b => [b.d, b]))).get(d);
  function advance(book, onDay) {
    for (const d of days.filter(d => book.lastDate && d > book.lastDate && d <= asOf)) {
      for (const t of book.trades) {
        if (!live(t) || d <= t.placed) continue;
        const b = barOn(t.sym, d);
        if (!b) { t.missing = (t.missing || 0) + 1; if (t.status === 'pending' && t.missing >= AP.orderDays) { t.status = 'expired'; t.exitDate = d; } continue; }
        simDay(t, b);
        t.last = b.c; t.lastDate = d;
      }
      onDay?.(d);
    }
    book.lastDate = asOf;
  }
  const apEquity = () => ap.start + ap.trades.reduce((s, t) => s + (t.status === 'closed' ? t.pl || 0 : t.status === 'open' ? unreal(t, t.last ?? t.fill) : 0), 0);
  const firstRun = !ap.lastDate;
  advance(tracker);
  advance(ap, d => { ap.equity.push({ d, eq: Math.round(apEquity() * 100) / 100 }); });
  if (firstRun) ap.equity.push({ d: asOf, eq: ap.start });

  // every idea is tracked as if it had been traded (no money limits): this shows which setups work
  const known = new Set(tracker.trades.map(t => t.id));
  for (const i of topIdeas) {
    const id = asOf + ':' + i.sym;
    if (known.has(id)) continue;
    tracker.trades.push({ id, sym: i.sym, sector: i.sector, cap: capGroup(i.index), side: i.side, setup: i.setup, setupName: i.setupName, score: i.score, order: i.order, entry: i.entry, stop: i.stop, target: i.target, placed: asOf, regime, status: 'pending', sessions: 0 });
  }
  const cutoff = new Date(Date.parse(asOf) - 400 * 864e5).toISOString().slice(0, 10);
  tracker.trades = tracker.trades.filter(t => live(t) || t.placed >= cutoff);

  // autopilot: new orders for the next session from the best ideas
  const apNew = [];
  // a rerun of the same night replaces that night's orders (no session has seen them yet)
  ap.trades = ap.trades.filter(t => !(t.status === 'pending' && t.placed === asOf && !t.sessions));
  {
    const eq = apEquity();
    const active = ap.trades.filter(live);
    let gross = active.reduce((s, t) => s + (t.status === 'open' ? (t.last ?? t.fill) : t.entry) * t.qty, 0);
    const perSector = {};
    for (const t of active) perSector[t.sector] = (perSector[t.sector] || 0) + 1;
    for (const i of topIdeas) {
      if (active.length >= AP.maxOpen) break;
      if (i.score < AP.minScore) continue;
      if (active.some(t => t.sym === i.sym) || ap.trades.some(t => t.id === asOf + ':' + i.sym)) continue;
      if ((perSector[i.sector] || 0) >= AP.maxPerSector) continue;
      const risk = Math.abs(i.entry - i.stop);
      const want = Math.min(Math.floor(eq * AP.riskPct / 100 / risk), Math.floor(eq * AP.maxPosPct / 100 / i.entry));
      const qty = Math.min(want, Math.floor((eq * AP.maxGrossPct / 100 - gross) / i.entry));
      if (!(qty >= 1) || qty < want * AP.minSizePct / 100) continue;
      const t = { id: asOf + ':' + i.sym, sym: i.sym, name: i.name, sector: i.sector, cap: capGroup(i.index), side: i.side, setup: i.setup, setupName: i.setupName, score: i.score, order: i.order, entry: i.entry, stop: i.stop, target: i.target, qty, placed: asOf, regime, status: 'pending', sessions: 0 };
      ap.trades.push(t); active.push(t); apNew.push(t);
      gross += qty * i.entry; perSector[i.sector] = (perSector[i.sector] || 0) + 1;
    }
  }
  const apCut = new Date(Date.parse(asOf) - 730 * 864e5).toISOString().slice(0, 10);
  ap.trades = ap.trades.filter(t => live(t) || t.placed >= apCut);
  ap.equity = ap.equity.filter(e => e.d >= apCut);
  let peak = -Infinity, maxDD = 0;
  for (const e of ap.equity) { peak = Math.max(peak, e.eq); maxDD = Math.max(maxDD, (peak - e.eq) / peak * 100); }
  const apNow = apEquity();
  const apSummary = { equity: Math.round(apNow * 100) / 100, returnPct: Math.round((apNow / ap.start - 1) * 10000) / 100, maxDrawdownPct: Math.round(maxDD * 100) / 100, ...summarize(ap.trades.filter(t => t.status !== 'pending')), pending: ap.trades.filter(t => t.status === 'pending').length, newOrders: apNew.map(t => t.sym) };
  const T = tracker.trades;
  const perf = {
    asOf, since: T.length ? T.reduce((m, t) => t.placed < m ? t.placed : m, asOf) : asOf,
    all: summarize(T),
    bySetup: groupStats(T, t => `${t.setupName} (${t.side})`),
    bySide: groupStats(T, t => t.side === 'long' ? 'Long' : 'Short'),
    byCap: groupStats(T, t => t.cap),
    byScore: groupStats(T, t => scoreBucket(t.score)),
    byRegime: groupStats(T, t => 'Market ' + t.regime),
    autopilot: { bySetup: groupStats(ap.trades, t => `${t.setupName} (${t.side})`) },
  };
  log(`autopilot: equity ${apSummary.equity}, ${apSummary.open} open, ${apSummary.pending} pending, ${apNew.length} new orders; idea tracker: ${T.length} ideas, ${perf.all.closed} closed`);

  // ---- files ----
  const latest = {
    app: 'candledesk-agent', v: 1,
    generated: new Date().toISOString(), asOf, mock: MOCK, feed: MOCK ? 'mock' : feed,
    market: { regime, spy: { close: r2(spy.close), sma50: r2(spy.sma50), sma200: r2(spy.sma200), rsi: r2(spy.rsi), ret1m: r2(spy.ret1m), ret3m: r2(spy.ret3m) } },
    rules: RULES, setups: SETUPS,
    stats: { ...stats, ideasFound: ideas.length, watchFound: kept.length },
    changes, problems,
    ideas: topIdeas, watch: topWatch,
    autopilot: apSummary,
  };
  write('latest.json', JSON.stringify(latest));
  write('ideas.csv', ideasCsv(topIdeas, asOf));
  write('watchlist.csv', watchCsv(topWatch, asOf));
  write('prices.csv', pricesCsv(topIdeas, lastBars));
  write('charts.json', JSON.stringify(chartData(topIdeas, fullBars, asOf)));
  write('prompt.md', prompt(latest, perf));
  write('autopilot.json', JSON.stringify({ app: 'candledesk-autopilot', asOf, start: ap.start, lastDate: ap.lastDate, rules: AP, summary: apSummary, equity: ap.equity, trades: ap.trades }));
  write('stats.json', JSON.stringify(perf));
  write('tracker.json', JSON.stringify(tracker));
  write('autopilot-trades.csv', tradesCsv(ap.trades, true));
  write('idea-outcomes.csv', tradesCsv(T, false));
  write(`archive/${asOf}.json`, JSON.stringify({ asOf, regime, ideas: topIdeas.map(i => ({ sym: i.sym, side: i.side, setup: i.setup, score: i.score, order: i.order, entry: i.entry, stop: i.stop, target: i.target, close: i.m.close, atr: i.m.atr })) }));
  // keep about a year of archives
  const arch = path.join(OUT, 'archive');
  const files = fs.readdirSync(arch).filter(f => f.endsWith('.json')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 260))) fs.unlinkSync(path.join(arch, f));
  write('state.json', JSON.stringify(state));
  write('log.txt', logs.join('\n') + '\n');
  log(`done: ${topIdeas.length} ideas, ${topWatch.length} on the waiting list`);
}

const pick = m => ({ close: m.close, chgPct: m.chgPct, rsi: m.rsi, atr: m.atr, atrPct: m.atrPct, ema21: m.ema21, sma50: m.sma50, sma200: m.sma200, hi20: m.hi20, lo20: m.lo20, relVol: m.relVol, dollarVol20: m.dollarVol20, ret3m: m.ret3m, rs3m: m.rs3m });

// ---------------- CSV ----------------
const q = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (cols, rows) => [cols.map(c => c[0]).join(','), ...rows.map(r => cols.map(c => q(c[1](r))).join(','))].join('\n') + '\n';
const M = k => r => r.m[k];
const IDEA_COLS = [
  ['Scan date', r => r.asOf], ['Rank', r => r.rank], ['Symbol', r => r.sym], ['Name', r => r.name], ['Sector', r => r.sector], ['Index', r => r.index],
  ['Side', r => r.side], ['Setup', r => r.setupName], ['Score', r => r.score], ['Order type', r => r.order], ['Entry', r => r.entry], ['Stop', r => r.stop], ['Target', r => r.target],
  ['Risk per share', r => r.risk], ['Risk in ATR', r => r.riskAtr], ['Reward/risk', () => RULES.rr], ['Shares (1% of $100k)', r => r.shares], ['Position $', r => r.positionValue], ['Risk $', r => r.riskDollars],
  ['Close', M('close')], ['Open', M('open')], ['High', M('high')], ['Low', M('low')], ['Prev close', M('prevClose')], ['Change %', M('chgPct')], ['Volume', M('volume')],
  ['SMA 20', M('sma20')], ['SMA 50', M('sma50')], ['SMA 200', M('sma200')], ['EMA 21', M('ema21')], ['SMA 50 slope 10d %', M('sma50Slope')], ['SMA 200 slope 20d %', M('sma200Slope')],
  ['RSI 14', M('rsi')], ['RSI prev', M('rsiPrev')], ['MACD', M('macd')], ['MACD signal', M('macdSignal')], ['MACD hist', M('macdHist')], ['MACD hist prev', M('macdHistPrev')],
  ['BB upper', M('bbUpper')], ['BB lower', M('bbLower')], ['BB width %', M('bbWidthPct')], ['ATR 14', M('atr')], ['ATR %', M('atrPct')],
  ['20d high (prior)', M('hi20')], ['20d low (prior)', M('lo20')], ['52w high', M('hi52')], ['52w low', M('lo52')],
  ['% from 52w high', r => r2((r.m.close / r.m.hi52 - 1) * 100)], ['% from 52w low', r => r2((r.m.close / r.m.lo52 - 1) * 100)],
  ['Avg volume 20d', M('avgVol20')], ['Relative volume', M('relVol')], ['Avg $ volume 20d ($M)', r => r2(r.m.dollarVol20 / 1e6)], ['Close position in day range', M('closePos')],
  ['Return 1m %', M('ret1m')], ['Return 3m %', M('ret3m')], ['Return 6m %', M('ret6m')], ['vs SPY 3m %', M('rs3m')],
  ['Next earnings', r => r.earnings], ['Trading days to earnings', r => r.earnDays], ['Shortable (easy to borrow)', r => r.shortable == null ? 'not checked' : r.shortable ? 'yes' : 'no'],
  ['From waiting list since', r => r.fromWatch?.added || ''], ['Reasoning', r => r.reasons.join(' ')], ['Warnings', r => r.warnings.join('; ')],
];
function ideasCsv(ideas, asOf) { return csv(IDEA_COLS, ideas.map(i => ({ ...i, asOf }))); }
function watchCsv(w, asOf) {
  return csv([
    ['Scan date', () => asOf], ['Symbol', r => r.sym], ['Name', r => r.name], ['Sector', r => r.sector], ['Index', r => r.index], ['Side', r => r.side], ['Setup waiting for', r => r.setupName],
    ['Score', r => r.score], ['Trigger', r => r.trigger], ['Trigger level', r => r.level], ['Distance to level %', r => r.distPct], ['On list since', r => r.added], ['Trading days on list', r => r.days],
    ['Close', M('close')], ['Change %', M('chgPct')], ['RSI 14', M('rsi')], ['ATR 14', M('atr')], ['ATR %', M('atrPct')], ['EMA 21', M('ema21')], ['SMA 50', M('sma50')], ['SMA 200', M('sma200')],
    ['20d high (prior)', M('hi20')], ['20d low (prior)', M('lo20')], ['Relative volume', M('relVol')], ['Avg $ volume 20d ($M)', r => r2(r.m.dollarVol20 / 1e6)], ['Return 3m %', M('ret3m')], ['vs SPY 3m %', M('rs3m')],
    ['Next earnings', r => r.earnings], ['Warnings', r => r.warnings.join('; ')],
  ], w);
}
// Still charts for the Ideas screen: the last ~6 months of daily candles with EMA 20, SMA 50 and SMA 200.
// The averages are worked out on the whole daily history, so the SMA 200 is right from the first candle shown.
const CHART_BARS = 126;
function chartData(ideas, fullBars, asOf) {
  const charts = {};
  for (const i of ideas) {
    const b = fullBars[i.sym]; if (!b) continue;
    const c = b.map(x => x.c), e20 = ema(c, 20), s50 = sma(c, 50), s200 = sma(c, 200), k = Math.max(0, b.length - CHART_BARS);
    const cut = (a, f = r2) => a.slice(k).map(v => v == null ? null : f(v));
    const bs = b.slice(k);
    charts[i.sym] = { d: bs.map(x => x.d), o: bs.map(x => r2(x.o)), h: bs.map(x => r2(x.h)), l: bs.map(x => r2(x.l)), c: bs.map(x => r2(x.c)), v: bs.map(x => Math.round(x.v)),
      e20: cut(e20), s50: cut(s50), s200: cut(s200) };
  }
  return { app: 'candledesk-charts', v: 1, asOf, bars: CHART_BARS, charts };
}

function pricesCsv(ideas, lastBars) {
  const rows = [];
  for (const i of ideas) for (const b of lastBars[i.sym] || []) rows.push([i.sym, b.d, r2(b.o), r2(b.h), r2(b.l), r2(b.c), b.v]);
  return 'Symbol,Date,Open,High,Low,Close,Volume\n' + rows.map(r => r.join(',')).join('\n') + '\n';
}

function tradesCsv(list, money) {
  const cols = [['Scan date', t => t.placed], ['Symbol', t => t.sym], ['Sector', t => t.sector], ['Size group', t => t.cap], ['Side', t => t.side], ['Setup', t => t.setupName], ['Score', t => t.score],
    ['Market at signal', t => t.regime], ['Order type', t => t.order], ['Order price', t => t.entry], ['Stop', t => t.stop], ['Target', t => t.target],
    ...(money ? [['Shares', t => t.qty]] : []), ['Status', t => t.status], ['Fill date', t => t.fillDate], ['Fill price', t => t.fill],
    ['Exit date', t => t.exitDate], ['Exit price', t => t.exit], ['Exit reason', t => t.reason], ['Days held', t => t.held], ['Result (R)', t => t.r],
    ...(money ? [['P/L $', t => t.pl ?? (t.status === 'open' ? r2(unreal(t, t.last ?? t.fill)) : '')]] : []), ['Last close', t => t.last]];
  return csv(cols, [...list].sort((a, b) => a.placed < b.placed ? 1 : a.placed > b.placed ? -1 : b.score - a.score));
}

const statRow = r => `| ${r.key} | ${r.placed} | ${r.closed} | ${r.winRate ?? '—'}% | ${r.avgR ?? '—'} | ${r.totalR} |`;
function prompt(L, S) {
  const sp = L.market.spy;
  return `# Trade ideas review: scan of ${L.asOf}

You are helping me review swing-trade ideas (holding days to a few weeks) for my **paper trading** account.
The ideas come from a rules-based scanner run on daily candles after the close of ${L.asOf}.

## Files attached
- **ideas.csv**: up to ${L.rules.maxIdeas} ideas, ranked by the scanner's score (0–100). One row per idea, with the planned order (entry, stop, target), position size for 1% risk on a $100,000 account, and the indicator values behind it. "Reasoning" explains why it was picked; "Warnings" lists known concerns.
- **watchlist.csv**: stocks close to a setup but not ready yet, with the trigger the scanner is waiting for.
- **prices.csv** (optional): the last 60 daily candles for each idea.

## Market
SPY closed at ${sp.close}; SMA 50 ${sp.sma50}, SMA 200 ${sp.sma200}, RSI ${sp.rsi}; 1-month ${sp.ret1m}%, 3-month ${sp.ret3m}%. Scanner's read: **${L.market.regime === 'up' ? 'uptrend' : L.market.regime === 'down' ? 'downtrend' : 'mixed'}**.

## Setups
- Uptrend pullback (long) / Downtrend rally (short): trend intact, price came back to the EMA 21 and turned. Limit order at the last close.
- Breakout (long) / Breakdown (short): close beyond the prior 20-day high/low on at least 1.5× normal volume. Stop-entry order just beyond the day's high/low.
- Oversold bounce (long) / Overbought fade (short): RSI under 32 above the SMA 200 / over 68 below the SMA 200, turning.
- Stops: below/above the recent swing, kept between ${L.rules.stopMinAtr} and ${L.rules.stopMaxAtr} ATR. Targets: ${L.rules.rr}× the risk. Orders expire after 3 trading days if not filled.
- Excluded: price under $${L.rules.minPrice}, average traded value under $${L.rules.minDollarVol / 1e6}M a day, earnings within ${L.rules.earningsSkipDays} trading days, shorts that are not easy to borrow.

## How the setups have done so far
Every idea since ${S.since} is followed as if it had been traded (same rules, no money limits). "R" = result in multiples of the risk (stop distance); +2R is a full target, -1R a full stop.
${S.all.closed ? `| Setup | Ideas | Closed | Win rate | Avg R | Total R |\n|---|---|---|---|---|---|\n${S.bySetup.map(statRow).join('\n')}` : 'No closed trades yet: too early to judge.'}

The autopilot account (separate, $${AP.start.toLocaleString('en-US')} start, 1% risk, max ${AP.maxOpen} positions) is at $${L.autopilot.equity.toLocaleString('en-US')} (${L.autopilot.returnPct >= 0 ? '+' : ''}${L.autopilot.returnPct}%).

## What I'd like from you
1. Pick the 10 best long and the 10 best short ideas, and say why, in one or two sentences each.
2. Point out ideas to skip: crowded sectors, levels that look wrong on the chart, news or events the scanner can't see (if you can check news, do).
3. Check sector concentration: I don't want more than 3 open positions in one sector.
4. Flag anything on the waiting list that looks close to triggering.
5. Keep in mind: this is paper trading for learning; the rules are simple and not proven yet.
`;
}

main().catch(e => { console.error(e); try { write('error.txt', `${new Date().toISOString()}\n${e.stack || e.message}\n`); } catch {} process.exit(1); });
