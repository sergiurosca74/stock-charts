// Daily-candle trade simulation, shared by the autopilot account and the idea tracker.
// All decisions use one candle per day, so when a candle touches both the stop and the target
// the stop is assumed to come first (the cautious choice).

export const AP = {
  start: 100000,
  riskPct: 1,           // % of equity risked per trade
  maxPosPct: 25,        // largest position as % of equity
  maxGrossPct: 200,     // open + pending positions together, as % of equity (normal 2:1 margin account)
  minSizePct: 50,       // skip an order squeezed below half of its normal 1%-risk size
  maxOpen: 10,          // open positions + pending orders
  maxPerSector: 3,
  minScore: 60,
  orderDays: 3,         // pending orders expire after this many sessions
  timeStopDays: 20,     // exit at the close after this many sessions in the trade
};

const r4 = v => Math.round(v * 10000) / 10000;

// Advance one trade by one daily candle b = {d,o,h,l,c}. Returns true if the trade changed state.
export function simDay(t, b) {
  const long = t.side === 'long';
  if (t.status === 'pending') {
    t.sessions = (t.sessions || 0) + 1;
    let px = null;
    if (t.order === 'limit') { if (long ? b.l <= t.entry : b.h >= t.entry) px = long ? Math.min(t.entry, b.o) : Math.max(t.entry, b.o); }
    else if (long ? b.h >= t.entry : b.l <= t.entry) px = long ? Math.max(t.entry, b.o) : Math.min(t.entry, b.o);
    if (px == null) {
      if (t.sessions >= AP.orderDays) { t.status = 'expired'; t.exitDate = b.d; return true; }
      return false;
    }
    t.status = 'open'; t.fill = r4(px); t.fillDate = b.d; t.held = 0;
    t.risk = Math.abs(t.fill - t.stop) || Math.abs(t.entry - t.stop);
    // a stop inside the fill day counts (we can't know the order of moves inside a daily candle)
    if (long ? b.l <= t.stop : b.h >= t.stop) close(t, t.stop, b.d, 'stop');
    return true;
  }
  if (t.status === 'open') {
    t.held++;
    if (long ? b.o <= t.stop : b.o >= t.stop) close(t, b.o, b.d, 'stop (gap)');
    else if (long ? b.l <= t.stop : b.h >= t.stop) close(t, t.stop, b.d, 'stop');
    else if (long ? b.o >= t.target : b.o <= t.target) close(t, b.o, b.d, 'target (gap)');
    else if (long ? b.h >= t.target : b.l <= t.target) close(t, t.target, b.d, 'target');
    else if (t.held >= AP.timeStopDays) close(t, b.c, b.d, 'time');
    else return false;
    return true;
  }
  return false;
}

function close(t, px, d, reason) {
  const long = t.side === 'long';
  t.status = 'closed'; t.exit = r4(px); t.exitDate = d; t.reason = reason;
  const per = long ? t.exit - t.fill : t.fill - t.exit;
  t.r = Math.round(per / t.risk * 100) / 100;
  if (t.qty) t.pl = Math.round(per * t.qty * 100) / 100;
}

export const unreal = (t, close) => (t.side === 'long' ? close - t.fill : t.fill - close) * t.qty;

// Summary numbers for a list of trades with r (and optionally pl)
export function summarize(list) {
  const closed = list.filter(t => t.status === 'closed');
  const wins = closed.filter(t => t.r > 0), losses = closed.filter(t => t.r <= 0);
  const sum = a => a.reduce((s, t) => s + t.r, 0);
  const gw = sum(wins), gl = -sum(losses);
  const placed = list.length, filled = list.filter(t => t.fillDate).length, expired = list.filter(t => t.status === 'expired').length;
  return {
    placed, filled, expired, open: list.filter(t => t.status === 'open').length, closed: closed.length,
    fillRate: placed - list.filter(t => t.status === 'pending').length ? Math.round(filled / (filled + expired) * 100) : null,
    winRate: closed.length ? Math.round(wins.length / closed.length * 100) : null,
    avgR: closed.length ? Math.round(sum(closed) / closed.length * 100) / 100 : null,
    totalR: Math.round(sum(closed) * 100) / 100,
    avgWinR: wins.length ? Math.round(gw / wins.length * 100) / 100 : null,
    avgLossR: losses.length ? Math.round(-gl / losses.length * 100) / 100 : null,
    profitFactor: gl > 0 ? Math.round(gw / gl * 100) / 100 : null,
    avgDays: closed.length ? Math.round(closed.reduce((s, t) => s + (t.held || 0), 0) / closed.length * 10) / 10 : null,
    pl: list.some(t => t.qty) ? Math.round(closed.reduce((s, t) => s + (t.pl || 0), 0) * 100) / 100 : undefined,
  };
}

export function groupStats(list, keyFn) {
  const by = new Map();
  for (const t of list) { const k = keyFn(t); if (k == null) continue; (by.get(k) || by.set(k, []).get(k)).push(t); }
  return [...by.entries()].map(([k, l]) => ({ key: k, ...summarize(l) })).sort((a, b) => b.closed - a.closed || b.placed - a.placed);
}

export const scoreBucket = s => s >= 80 ? '80+' : s >= 70 ? '70–79' : s >= 60 ? '60–69' : 'under 60';
export const capGroup = idx => /S&P 500|Nasdaq 100/.test(idx || '') ? 'Large cap' : 'Mid cap';
