// Indicator math and setup rules for the nightly scanner. Pure functions, no I/O.

export const RULES = {
  minPrice: 10,          // skip stocks under $10
  minDollarVol: 20e6,    // average traded value per day (shares × price) over 20 days
  minBars: 220,          // need ~1 year of daily candles (SMA 200 + slope)
  equity: 100000,        // sizing in the files assumes this paper account (the app re-sizes to yours)
  riskPct: 1,            // % of equity risked per trade
  maxPosPct: 25,         // largest position as % of equity
  rr: 2,                 // target = 2 × risk
  stopMinAtr: 1.0, stopMaxAtr: 2.5,
  earningsSkipDays: 3,   // no idea when earnings are this many trading days away or fewer
  earningsWarnDays: 10,  // warn when earnings fall inside a typical holding period
  maxIdeas: 100,
  maxWatch: 150,
  watchDays: 15,         // waiting-list entries expire after this many trading days
  watchCooldown: 10,     // an expired entry can't come back for this many trading days
};

export const SETUPS = {
  pullback: { name: 'Uptrend pullback', side: 'long', order: 'limit' },
  breakout: { name: 'Breakout', side: 'long', order: 'stop' },
  bounce: { name: 'Oversold bounce', side: 'long', order: 'limit' },
  rally: { name: 'Downtrend rally', side: 'short', order: 'limit' },
  breakdown: { name: 'Breakdown', side: 'short', order: 'stop' },
  fade: { name: 'Overbought fade', side: 'short', order: 'limit' },
};

// ---------- indicators (arrays in, arrays out; null until enough data) ----------
export function sma(a, n) {
  const out = new Array(a.length).fill(null); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
}
export function ema(a, n) {
  const out = new Array(a.length).fill(null), k = 2 / (n + 1);
  let e = null, s = 0;
  for (let i = 0; i < a.length; i++) {
    if (i < n) { s += a[i]; if (i === n - 1) { e = s / n; out[i] = e; } continue; }
    e = a[i] * k + e * (1 - k); out[i] = e;
  }
  return out;
}
export function rsi(c, n = 14) {
  const out = new Array(c.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } continue; }
    g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
export function atr(h, l, c, n = 14) {
  const out = new Array(c.length).fill(null); let a = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    if (i <= n) { a += tr; if (i === n) { a /= n; out[i] = a; } continue; }
    a = (a * (n - 1) + tr) / n; out[i] = a;
  }
  return out;
}
export function macd(c, f = 12, s = 26, sig = 9) {
  const ef = ema(c, f), es = ema(c, s);
  const m = c.map((_, i) => ef[i] != null && es[i] != null ? ef[i] - es[i] : null);
  const start = m.findIndex(x => x != null);
  const sg = new Array(c.length).fill(null);
  if (start >= 0) { const e = ema(m.slice(start), sig); e.forEach((x, i) => sg[start + i] = x); }
  return { m, s: sg, h: m.map((x, i) => x != null && sg[i] != null ? x - sg[i] : null) };
}
export function bollinger(c, n = 20, k = 2) {
  const mid = sma(c, n);
  return c.map((_, i) => {
    if (mid[i] == null) return null;
    let v = 0; for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n);
    return { mid: mid[i], up: mid[i] + k * sd, lo: mid[i] - k * sd };
  });
}

const pct = (a, b) => (b ? (a / b - 1) * 100 : null);
const max = (a, from, to) => { let m = -Infinity; for (let i = Math.max(0, from); i <= to; i++) m = Math.max(m, a[i]); return m; };
const min = (a, from, to) => { let m = Infinity; for (let i = Math.max(0, from); i <= to; i++) m = Math.min(m, a[i]); return m; };
export const r2 = v => v == null || !isFinite(v) ? null : Math.round(v * 100) / 100;
const f2 = v => v == null ? '—' : v.toFixed(2);
const sgn = v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%';

// bars: [{d:'YYYY-MM-DD', o,h,l,c,v}] oldest first
export function metrics(bars) {
  const n = bars.length, t = n - 1;
  if (n < RULES.minBars) return null;
  const o = bars.map(b => b.o), h = bars.map(b => b.h), l = bars.map(b => b.l), c = bars.map(b => b.c), v = bars.map(b => b.v);
  const s20 = sma(c, 20), s50 = sma(c, 50), s200 = sma(c, 200), e21 = ema(c, 21), R = rsi(c), A = atr(h, l, c), M = macd(c), B = bollinger(c);
  const vAvg = sma(v, 20), dv = sma(c.map((x, i) => x * v[i]), 20);
  const range = h[t] - l[t];
  return {
    date: bars[t].d,
    open: o[t], high: h[t], low: l[t], close: c[t], prevClose: c[t - 1], volume: v[t],
    chgPct: pct(c[t], c[t - 1]),
    sma20: s20[t], sma50: s50[t], sma200: s200[t], ema21: e21[t],
    sma50Slope: pct(s50[t], s50[t - 10]),   // % change of SMA 50 over 10 days
    sma200Slope: pct(s200[t], s200[t - 20]), // % change of SMA 200 over 20 days
    rsi: R[t], rsiPrev: R[t - 1],
    macd: M.m[t], macdSignal: M.s[t], macdHist: M.h[t], macdHistPrev: M.h[t - 1],
    bbUpper: B[t].up, bbLower: B[t].lo, bbWidthPct: (B[t].up - B[t].lo) / B[t].mid * 100,
    atr: A[t], atrPct: A[t] / c[t] * 100,
    hi20: max(h, t - 20, t - 1), lo20: min(l, t - 20, t - 1), // prior 20 days, today excluded
    hi10: max(h, t - 9, t), lo10: min(l, t - 9, t),
    high3: max(h, t - 2, t), low3: min(l, t - 2, t),
    hi52: max(h, t - 251, t), lo52: min(l, t - 251, t),
    avgVol20: vAvg[t - 1], relVol: vAvg[t - 1] ? v[t] / vAvg[t - 1] : null,
    dollarVol20: dv[t],
    closePos: range > 0 ? (c[t] - l[t]) / range : 0.5, // 0 = closed at the low, 1 = at the high
    ret1m: pct(c[t], c[t - 21]), ret3m: pct(c[t], c[t - 63]), ret6m: pct(c[t], c[t - 126]),
  };
}

// ---------- setups ----------
// ctx: { regime: 'up'|'down'|'mixed', spy3m, shortable: true|false|null, earnDays: number|null, earnDate }
export function evaluate(m, ctx) {
  const A = m.atr;
  const trendUp = m.close > m.sma50 && m.sma50 > m.sma200 && m.sma50Slope > 0;
  const trendDown = m.close < m.sma50 && m.sma50 < m.sma200 && m.sma50Slope < 0;
  const hits = [], watch = [];

  // longs
  if (trendUp && m.low <= m.ema21 + 0.3 * A && m.close >= m.ema21 - 0.5 * A && m.rsi >= 38 && m.rsi <= 58 && m.close > m.prevClose)
    hits.push('pullback');
  if (m.close > m.hi20 && m.relVol >= 1.5 && m.close > m.sma50 && m.closePos >= 0.6)
    hits.push('breakout');
  if (m.close > m.sma200 && m.rsi <= 32 && (m.rsi > m.rsiPrev || m.close > m.prevClose))
    hits.push('bounce');
  // shorts
  if (trendDown && m.high >= m.ema21 - 0.3 * A && m.close <= m.ema21 + 0.5 * A && m.rsi >= 42 && m.rsi <= 62 && m.close < m.prevClose)
    hits.push('rally');
  if (m.close < m.lo20 && m.relVol >= 1.5 && m.close < m.sma50 && m.closePos <= 0.4)
    hits.push('breakdown');
  if (m.close < m.sma200 && m.rsi >= 68 && (m.rsi < m.rsiPrev || m.close < m.prevClose))
    hits.push('fade');

  // waiting list: close to a setup, not there yet
  if (!hits.includes('pullback') && trendUp && m.close > m.ema21 + 0.3 * A && m.close - m.ema21 <= 2.5 * A && m.rsi >= 50 && m.rsi <= 70)
    watch.push({ setup: 'pullback', level: m.ema21, trigger: `Pullback to EMA 21 (~${f2(m.ema21)}) with RSI between 38 and 58, then a higher close` });
  if (!hits.includes('breakout') && m.close > m.sma50 && m.sma50 > m.sma200 && m.close >= m.hi20 * 0.97 && m.close <= m.hi20 && m.hi10 - m.lo10 <= 4 * A)
    watch.push({ setup: 'breakout', level: m.hi20, trigger: `Close above the 20-day high (${f2(m.hi20)}) on 1.5× normal volume` });
  if (!hits.includes('bounce') && m.close > m.sma200 && m.rsi > 32 && m.rsi <= 40 && m.rsi < m.rsiPrev)
    watch.push({ setup: 'bounce', level: m.sma200, trigger: `RSI under 32 (now ${m.rsi.toFixed(0)}) while price stays above SMA 200 (${f2(m.sma200)}), then a turn up` });
  if (!hits.includes('rally') && trendDown && m.close < m.ema21 - 0.3 * A && m.ema21 - m.close <= 2.5 * A && m.rsi >= 30 && m.rsi <= 50)
    watch.push({ setup: 'rally', level: m.ema21, trigger: `Rally up to EMA 21 (~${f2(m.ema21)}) with RSI between 42 and 62, then a lower close` });
  if (!hits.includes('breakdown') && m.close < m.sma50 && m.sma50 < m.sma200 && m.close <= m.lo20 * 1.03 && m.close >= m.lo20 && m.hi10 - m.lo10 <= 4 * A)
    watch.push({ setup: 'breakdown', level: m.lo20, trigger: `Close below the 20-day low (${f2(m.lo20)}) on 1.5× normal volume` });
  if (!hits.includes('fade') && m.close < m.sma200 && m.rsi >= 60 && m.rsi < 68 && m.rsi > m.rsiPrev)
    watch.push({ setup: 'fade', level: m.sma200, trigger: `RSI over 68 (now ${m.rsi.toFixed(0)}) while price stays below SMA 200 (${f2(m.sma200)}), then a turn down` });

  const ideas = [];
  for (const id of hits) {
    const s = SETUPS[id];
    if (s.side === 'short' && ctx.shortable === false) continue;
    const p = plan(m, id);
    if (!p) continue;
    const sc = score(m, id, ctx, p);
    ideas.push({ setup: id, setupName: s.name, side: s.side, ...p, score: sc.score, reasons: reasons(m, id, ctx, p), warnings: sc.warnings });
  }
  const waits = watch.filter(w => SETUPS[w.setup].side === 'long' || ctx.shortable !== false).map(w => {
    const s = SETUPS[w.setup], sc = score(m, w.setup, ctx, null);
    return { setup: w.setup, setupName: s.name, side: s.side, level: r2(w.level), trigger: w.trigger, distPct: r2((w.level / m.close - 1) * 100), score: sc.score, warnings: sc.warnings };
  });
  return { ideas, watch: waits };
}

function plan(m, id) {
  const s = SETUPS[id], long = s.side === 'long', A = m.atr;
  const tick = Math.max(0.01, 0.05 * A);
  const entry = s.order === 'limit' ? m.close : long ? m.high + tick : m.low - tick;
  let structural;
  if (id === 'breakout') structural = Math.min(m.low, m.hi20) - 0.25 * A;
  else if (id === 'breakdown') structural = Math.max(m.high, m.lo20) + 0.25 * A;
  else structural = long ? m.low3 - 0.25 * A : m.high3 + 0.25 * A;
  let risk = long ? entry - structural : structural - entry;
  risk = Math.min(Math.max(risk, RULES.stopMinAtr * A), RULES.stopMaxAtr * A);
  const stop = long ? entry - risk : entry + risk;
  const target = long ? entry + RULES.rr * risk : entry - RULES.rr * risk;
  if (stop <= 0 || target <= 0) return null;
  let shares = Math.floor(RULES.equity * RULES.riskPct / 100 / risk);
  const cap = Math.floor(RULES.equity * RULES.maxPosPct / 100 / entry);
  const capped = shares > cap;
  shares = Math.min(shares, cap);
  if (shares < 1) return null;
  return { order: s.order, entry: r2(entry), stop: r2(stop), target: r2(target), risk: r2(risk), riskAtr: r2(risk / A), shares, capped, positionValue: r2(shares * entry), riskDollars: r2(shares * risk) };
}

function score(m, id, ctx, p) {
  const long = SETUPS[id].side === 'long';
  const warnings = [];
  let s = 50;
  // trend quality
  if (long) { if (m.sma50 > m.sma200) s += 5; if (m.sma200Slope > 0) s += 5; if (m.close > m.sma200) s += 3; }
  else { if (m.sma50 < m.sma200) s += 5; if (m.sma200Slope < 0) s += 5; if (m.close < m.sma200) s += 3; }
  // strength vs the market (3 months)
  if (ctx.spy3m != null && m.ret3m != null) {
    const rs = m.ret3m - ctx.spy3m;
    s += Math.max(-10, Math.min(10, (long ? rs : -rs) / 2));
  }
  // market direction
  if (ctx.regime === (long ? 'up' : 'down')) s += 8;
  else if (ctx.regime === (long ? 'down' : 'up')) { s -= 8; warnings.push(`Against the market: SPY is in a${long ? ' down' : 'n up'}trend`); }
  // volume
  if (id === 'breakout' || id === 'breakdown') s += Math.min(10, Math.max(0, (m.relVol - 1.5) * 8));
  else if (m.relVol != null && m.relVol < 1) s += 4; // quiet pullback / rally
  // momentum turning
  if (long && m.macdHist > m.macdHistPrev) s += 3;
  if (!long && m.macdHist < m.macdHistPrev) s += 3;
  // volatility sweet spot
  if (m.atrPct < 1.2 || m.atrPct > 6) { s -= 5; warnings.push(m.atrPct < 1.2 ? 'Low volatility: slow mover' : `High volatility: ATR ${m.atrPct.toFixed(1)}% of price`); }
  // 52-week extreme in the way
  if (p) {
    if (long && m.hi52 > p.entry && m.hi52 < p.target) { s -= 6; warnings.push(`52-week high (${f2(m.hi52)}) is below the target`); }
    if (!long && m.lo52 < p.entry && m.lo52 > p.target) { s -= 6; warnings.push(`52-week low (${f2(m.lo52)}) is above the target`); }
    if (p.capped) warnings.push(`Size capped at ${RULES.maxPosPct}% of equity (tight stop)`);
  }
  // earnings
  if (ctx.earnDays != null && ctx.earnDays <= RULES.earningsWarnDays) { s -= 10; warnings.push(`Earnings ${ctx.earnDate} (in ${ctx.earnDays} trading days)`); }
  if (ctx.earnDays == null && ctx.earnChecked === false) warnings.push('Earnings date not checked');
  if (!long && ctx.shortable == null) warnings.push('Short availability not checked');
  return { score: Math.round(Math.max(0, Math.min(100, s))), warnings };
}

function reasons(m, id, ctx, p) {
  const out = [], long = SETUPS[id].side === 'long';
  const trend = long
    ? `Uptrend: close ${f2(m.close)} above SMA 50 (${f2(m.sma50)})${m.sma50 > m.sma200 ? `, SMA 50 above SMA 200 (${f2(m.sma200)})` : ''}; SMA 50 ${m.sma50Slope > 0 ? 'rising' : 'flat/falling'}.`
    : `Downtrend: close ${f2(m.close)} below SMA 50 (${f2(m.sma50)})${m.sma50 < m.sma200 ? `, SMA 50 below SMA 200 (${f2(m.sma200)})` : ''}; SMA 50 ${m.sma50Slope < 0 ? 'falling' : 'flat/rising'}.`;
  const rsiTxt = `RSI ${m.rsi.toFixed(0)} (was ${m.rsiPrev.toFixed(0)})`;
  if (id === 'pullback') out.push(trend, `Pulled back to EMA 21 (${f2(m.ema21)}): low ${f2(m.low)}; ${rsiTxt} and closed higher.`);
  if (id === 'rally') out.push(trend, `Rallied up to EMA 21 (${f2(m.ema21)}): high ${f2(m.high)}; ${rsiTxt} and closed lower.`);
  if (id === 'breakout') out.push(`Closed at ${f2(m.close)}, above the 20-day high (${f2(m.hi20)}), on ${m.relVol.toFixed(1)}× normal volume, near the day's high.`, m.close > m.sma200 ? 'Price above SMA 50 and SMA 200.' : 'Price above SMA 50, still below SMA 200.');
  if (id === 'breakdown') out.push(`Closed at ${f2(m.close)}, below the 20-day low (${f2(m.lo20)}), on ${m.relVol.toFixed(1)}× normal volume, near the day's low.`, m.close < m.sma200 ? 'Price below SMA 50 and SMA 200.' : 'Price below SMA 50, still above SMA 200.');
  if (id === 'bounce') out.push(`Oversold: ${rsiTxt}, turning up, while still above SMA 200 (${f2(m.sma200)}).`);
  if (id === 'fade') out.push(`Overbought: ${rsiTxt}, turning down, while still below SMA 200 (${f2(m.sma200)}).`);
  if (ctx.spy3m != null && m.ret3m != null) {
    const rs = m.ret3m - ctx.spy3m;
    out.push(`3-month return ${sgn(m.ret3m)} vs SPY ${sgn(ctx.spy3m)} (${rs >= 0 ? 'stronger' : 'weaker'} than the market).`);
  }
  if (m.relVol != null && id !== 'breakout' && id !== 'breakdown') out.push(`Volume ${m.relVol.toFixed(1)}× its 20-day average.`);
  const how = p.order === 'limit' ? `${long ? 'Buy' : 'Short'} limit at ${f2(p.entry)} (yesterday's close)` : `${long ? 'Buy' : 'Short'} stop at ${f2(p.entry)} (triggers only if price ${long ? 'rises above the day\'s high' : 'falls below the day\'s low'})`;
  out.push(`Plan: ${how}; stop ${f2(p.stop)} (${p.riskAtr.toFixed(1)} ATR); target ${f2(p.target)} (${RULES.rr}R). ${p.shares} shares risk ${'$' + p.riskDollars.toFixed(0)} on $${RULES.equity.toLocaleString('en-US')}.`);
  return out;
}

// ---------- calendar helpers ----------
export function addBusinessDays(date, n) {
  const d = new Date(date + 'T12:00:00Z');
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w > 0 && w < 6) n--; }
  return d.toISOString().slice(0, 10);
}
// trading days after `from` up to and including `to` (weekends skipped; holidays not known)
export function businessDaysBetween(from, to) {
  if (to <= from) return 0;
  let n = 0; const d = new Date(from + 'T12:00:00Z');
  while (d.toISOString().slice(0, 10) < to) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w > 0 && w < 6) n++; }
  return n;
}
