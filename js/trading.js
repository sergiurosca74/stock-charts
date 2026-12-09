// Paper trading: order ticket, open positions, stop loss / take profit, ledger.
// Nothing here talks to a broker. Prices come from the app's data feeds.

const uid = () => Math.random().toString(36).slice(2, 10);
export const pnl = (tr, px) => (tr.side === 'long' ? px - tr.entry : tr.entry - px) * tr.qty;
const REASON = { manual: 'Closed by you', sl: 'Stop loss', tp: 'Take profit', expired: 'Expired, not filled', cancelled: 'Cancelled' };
const isPend = t => !!t.pending && t.exit == null && !t.void;
const isOpen = t => t.exit == null && !t.pending && !t.void;
const placedAt = t => t.entryT || t.order?.placedT || 0;
// planned result if the take profit / stop loss is hit, from the entry (or the order price while pending)
export function plan(t) {
  const px = t.entry ?? t.order?.px;
  if (px == null) return { win: null, loss: null, rr: null };
  const win = t.tp != null ? Math.abs(t.tp - px) * t.qty : null;
  const loss = t.sl != null ? -Math.abs(px - t.sl) * t.qty : null;
  return { win, loss, rr: win != null && loss ? win / -loss : null };
}
export const EXPIRY_DAYS = 3;

export function initTrading(ctx) {
  const { $, esc, store, openSheet, closeSheet, confirmBox, toast, LC, candle, syncSoon } = ctx;
  let trades = store.get('trades', []);
  let acct = store.get('acct', { start: 100000 });
  // strategies: each has its own ledger and starting balance. Older data becomes the "General" ledger.
  const fixAcct = a => { if (!a.strats || !a.strats.length) a.strats = [{ id: 'main', name: 'General', start: a.start || 100000, auto: true }]; return a; };
  // a trade whose strategy is missing (lost in an older sync) brings its strategy back
  const restore = () => {
    for (const x of acct.strats) if (x.name === 'Restored strategy') x.auto = true;
    for (const t of trades) if (t.strat && t.strat !== 'main' && !acct.strats.some(x => x.id === t.strat))
      acct.strats.push({ id: t.strat, name: t.stratName || 'Restored strategy', start: 100000, auto: true });
  };
  acct = fixAcct(acct);
  { const n = acct.strats.length; restore(); if (acct.strats.length !== n) store.set('acct', acct); }
  const strats = () => acct.strats;
  const stratOf = t => t.strat && strats().some(x => x.id === t.strat) ? t.strat : strats()[0].id;
  const stratName = id => (strats().find(x => x.id === id) || strats()[0]).name;
  let view = store.get('trView', 'all');             // which ledger the Trades screen shows (this device only)
  if (view !== 'all' && !strats().some(x => x.id === view)) view = 'all';
  const lastStrat = () => { const id = store.get('tkStrat', null); return strats().some(x => x.id === id) ? id : strats()[0].id; };
  const saveAcct = () => { store.set('acct', acct); syncSoon(); };
  const chk = store.get('trchk', {}); // id -> last time (ms) prices were checked for stops (local only)
  const lastPx = new Map();           // sym -> { p, ms, src }
  let filter = 'all';
  let day = ''; // 'YYYY-MM-DD': show only trades entered (or ordered) on that day, in this device's time zone
  const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // ledger sort (this device only): key + direction; 'def' keeps open trades on top, newest first
  const SORTS = { sym: 'Symbol', date: 'Date', rr: 'Reward/risk', win: 'At target', loss: 'At stop' };
  let sortBy = store.get('trSort', { k: 'def', d: -1 });
  const sortVal = (t, k) => { if (k === 'sym') return t.sym; if (k === 'date') return placedAt(t); const P = plan(t); return k === 'rr' ? P.rr : k === 'win' ? P.win : P.loss == null ? null : -P.loss; };
  const setSort = (k, d) => { sortBy = { k, d }; store.set('trSort', sortBy); render(); };
  let lines = [], markers = null, gen = 0; // gen: which dialog is current
  let ideaView = null; // { sym, side, entry, stop, target, order } levels of a scanner idea shown on the chart

  const save = () => { store.set('trades', trades); syncSoon(); };
  const saveChk = () => store.set('trchk', chk);
  const open = () => trades.filter(isOpen);
  const pending = () => trades.filter(isPend);
  const money = v => (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = v => (v >= 0 ? '+' : '-') + money(Math.abs(v)).replace('-', '');
  const pxf = v => v == null ? '—' : v.toFixed(v < 1 ? 4 : 2);
  const when = ms => ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const cls = v => v > 0 ? 'up' : v < 0 ? 'down' : '';
  const nyWhen = ms => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' NY';

  // end of the Nth trading session (4:00 PM New York) counting the session the order is placed for.
  // Weekends are skipped; market holidays are not known, so a holiday still counts as a day.
  function expiryFrom(ms, n = EXPIRY_DAYS) {
    const off = ctx.nyOff() * 1000, ny = new Date(ms + off);
    const day = new Date(Date.UTC(ny.getUTCFullYear(), ny.getUTCMonth(), ny.getUTCDate()));
    if (ny.getUTCHours() >= 16) day.setUTCDate(day.getUTCDate() + 1);
    for (let k = 0; ; day.setUTCDate(day.getUTCDate() + 1)) {
      const w = day.getUTCDay();
      if (w > 0 && w < 6 && ++k === n) break;
    }
    return day.getTime() + 16 * 3600e3 - off;
  }

  // ---- prices ----
  function setPx(sym, p, ms, src) {
    if (!(p > 0)) return;
    const o = lastPx.get(sym);
    if (o && o.ms > ms) return;
    lastPx.set(sym, { p, ms, src });
    checkStops(sym, p, ms, src);
  }
  function priceOf(sym) {
    const o = lastPx.get(sym);
    if (o) return o;
    if (sym === ctx.getSym()) { const b = ctx.getBars(); if (b.length) return { p: b[b.length - 1].close, ms: Date.now(), src: 'last candle' }; }
    return null;
  }

  // ---- stops while prices stream in ----
  // regular session only (9:30-16:00 New York, Monday-Friday)
  function inSession(ms) {
    const ny = new Date(ms + ctx.nyOff() * 1000), w = ny.getUTCDay(), m = ny.getUTCHours() * 60 + ny.getUTCMinutes();
    return w > 0 && w < 6 && m >= 570 && m < 960;
  }
  function checkStops(sym, p, ms, src) {
    let hit = false;
    // pending orders fill only on real trade prices during the session ('chart' = last candle close, time unknown)
    for (const tr of src === 'chart' || !inSession(ms) ? [] : pending()) {
      if (tr.sym !== sym || ms < tr.order.placedT || ms > tr.order.exp) continue;
      const long = tr.side === 'long', o = tr.order;
      const go = o.type === 'limit' ? (long ? p <= o.px : p >= o.px) : (long ? p >= o.px : p <= o.px);
      if (go) { fill(tr, p, ms); hit = true; }
      else chk[tr.id] = Math.max(chk[tr.id] || 0, ms);
    }
    for (const tr of open()) {
      if (tr.sym !== sym || ms < tr.entryT) continue;
      const long = tr.side === 'long';
      if (tr.sl != null && (long ? p <= tr.sl : p >= tr.sl)) { finish(tr, p, ms, 'sl'); hit = true; }
      else if (tr.tp != null && (long ? p >= tr.tp : p <= tr.tp)) { finish(tr, tr.tp, ms, 'tp'); hit = true; }
      else chk[tr.id] = Math.max(chk[tr.id] || 0, ms);
    }
    if (hit) save();
  }
  // ---- stops from candles (catches moves while the app was closed) ----
  // bars use New York wall-clock seconds; nyOff converts back to real time.
  function checkBars(sym, bars, sec) {
    const off = ctx.nyOff();
    let hit = false;
    // pending orders first: a fill here can then be stopped out by later candles
    for (const tr of pending()) {
      if (tr.sym !== sym) continue;
      const o = tr.order, long = tr.side === 'long';
      const from = Math.max(o.placedT, chk[tr.id] || 0);
      for (const b of bars) {
        const start = (b.time - off) * 1000, end = start + sec * 1000;
        // a daily (or longer) candle starts at midnight; trading starts at 9:30
        const eff = sec >= 86400 ? start + 9.5 * 3600e3 : start;
        if (eff < from) continue;
        if (eff >= o.exp) { expire(tr, 'expired'); hit = true; break; }
        let px = null;
        if (o.type === 'limit') { if (long ? b.low <= o.px : b.high >= o.px) px = long ? Math.min(o.px, b.open) : Math.max(o.px, b.open); }
        else if (long ? b.high >= o.px : b.low <= o.px) px = long ? Math.max(o.px, b.open) : Math.min(o.px, b.open);
        if (px != null) { fill(tr, px, eff, Math.min(end, Date.now())); hit = true; break; }
        chk[tr.id] = Math.max(chk[tr.id] || 0, Math.min(end, Date.now()));
      }
    }
    for (const tr of open()) {
      if (tr.sym !== sym || (tr.sl == null && tr.tp == null)) continue;
      const from = Math.max(tr.entryT, chk[tr.id] || 0);
      const long = tr.side === 'long';
      for (const b of bars) {
        const start = (b.time - off) * 1000, end = start + sec * 1000;
        if (start < from) continue; // only candles that began after entry / last check
        const slHit = tr.sl != null && (long ? b.low <= tr.sl : b.high >= tr.sl);
        const tpHit = tr.tp != null && (long ? b.high >= tr.tp : b.low <= tr.tp);
        if (slHit) { finish(tr, long ? Math.min(tr.sl, b.open) : Math.max(tr.sl, b.open), Math.min(end, Date.now()), 'sl'); hit = true; break; }
        if (tpHit) { finish(tr, long ? Math.max(tr.tp, b.open) : Math.min(tr.tp, b.open), Math.min(end, Date.now()), 'tp'); hit = true; break; }
        chk[tr.id] = Math.max(chk[tr.id] || 0, Math.min(end, Date.now()));
      }
    }
    saveChk();
    if (hit) save();
  }

  function fill(tr, px, ms, checked = ms) {
    tr.entry = Math.round(px * 10000) / 10000; tr.entryT = ms; delete tr.pending;
    chk[tr.id] = checked; saveChk();
    toast(`Order filled: ${tr.side === 'long' ? 'bought' : 'shorted'} ${tr.qty} ${tr.sym} at ${pxf(tr.entry)} (${tr.order.type} ${pxf(tr.order.px)})`);
    refresh();
  }
  function expire(tr, reason) {
    tr.void = true; tr.reason = reason; tr.exitT = Date.now();
    delete chk[tr.id]; saveChk();
    if (reason === 'expired') toast(`Order expired without a fill: ${tr.sym} ${tr.side === 'long' ? 'buy' : 'short'} ${tr.order.type} ${pxf(tr.order.px)}`);
    refresh();
  }
  // expire orders once their time is up and prices were followed until then (or a day later at the latest)
  setInterval(() => {
    let hit = false;
    for (const tr of pending()) {
      const now = Date.now(), exp = tr.order.exp;
      if (now > exp && ((chk[tr.id] || 0) >= exp - 15 * 60e3 || now > exp + 86400e3)) { expire(tr, 'expired'); hit = true; }
    }
    if (hit) save();
  }, 30000);

  function finish(tr, px, ms, reason) {
    tr.exit = px; tr.exitT = ms; tr.reason = reason;
    tr.pl = Math.round(pnl(tr, px) * 100) / 100;
    delete chk[tr.id]; saveChk();
    if (reason !== 'manual') toast(`${REASON[reason]}: ${tr.sym} ${tr.side} ${tr.qty} closed at ${pxf(px)} (${signed(tr.pl)})`);
    refresh();
  }

  // ---- totals ----
  function totals(sid = view) {
    let real = 0, unreal = 0, wins = 0, closed = 0, missing = 0, gw = 0, gl = 0, invL = 0, invS = 0;
    const start = sid === 'all' ? strats().reduce((s, x) => s + x.start, 0) : (strats().find(x => x.id === sid) || strats()[0]).start;
    for (const t of trades) {
      if (t.void || t.pending || (sid !== 'all' && stratOf(t) !== sid)) continue;
      if (t.exit != null) { real += t.pl; closed++; if (t.pl > 0) { wins++; gw += t.pl; } else gl -= t.pl; }
      else { const q = priceOf(t.sym); if (q) unreal += pnl(t, q.p); else missing++; if (t.side === 'long') invL += t.entry * t.qty; else invS += t.entry * t.qty; }
    }
    return { real, unreal, wins, closed, missing, pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : null, start, equity: start + real + unreal, invL, invS, inv: invL + invS };
  }

  // ---- screen ----
  function render() {
    const box = $('#trScreen');
    if (box.hidden) return;
    const T = totals(), sym = ctx.getSym(), q = priceOf(sym);
    const live = t => isOpen(t) || isPend(t);
    $('#trLedger').innerHTML = `<option value="all">All strategies (${strats().length})</option>` + strats().map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
    $('#trLedger').value = view;
    $('#trRen').hidden = view === 'all';
    const list = trades.filter(t => (view === 'all' || stratOf(t) === view) && (filter === 'all' || (filter === 'open' ? live(t) : !live(t))) && (!day || dayOf(placedAt(t)) === day))
      .sort((a, b) => {
        if (sortBy.k !== 'def') {
          const x = sortVal(a, sortBy.k), y = sortVal(b, sortBy.k);
          if (x == null || y == null) { if (x != y) return x == null ? 1 : -1; } // empty values last
          else if (x !== y) return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortBy.d;
        }
        return live(b) - live(a) || isPend(b) - isPend(a) || (b.exitT || placedAt(b)) - (a.exitT || placedAt(a));
      });
    const so = [['def,-1', 'Sort: open first, newest']];
    for (const [k, n] of Object.entries(SORTS)) if (k === 'sym') so.push([k + ',1', 'Symbol: A → Z'], [k + ',-1', 'Symbol: Z → A']); else so.push([k + ',-1', `${n}: ${k === 'date' ? 'newest' : k === 'loss' ? 'biggest loss' : 'highest'} first`], [k + ',1', `${n}: ${k === 'date' ? 'oldest' : k === 'loss' ? 'smallest loss' : 'lowest'} first`]);
    $('#trSort').innerHTML = so.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    $('#trSort').value = sortBy.k + ',' + (sortBy.k === 'def' ? -1 : sortBy.d);
    $('#trSum').innerHTML = `
      <div><span>Equity</span><b class="num">${money(T.equity)}</b></div>
      <div><span>Open P/L</span><b class="num ${cls(T.unreal)}">${signed(T.unreal)}</b></div>
      <div><span>Closed P/L</span><b class="num ${cls(T.real)}">${signed(T.real)}</b></div>
      <div title="Open positions at their entry cost, longs and shorts both counted as positive"><span>Invested</span><b class="num">${money(T.inv)}</b><small class="num"><span class="up">long ${money(T.invL)}</span> · <span class="down">short ${money(T.invS)}</span></small></div>
      <div><span>Win rate</span><b class="num">${T.closed ? Math.round(T.wins / T.closed * 100) + '%' : '—'}</b><small>${T.closed} closed</small></div>
      <div><span>Profit factor</span><b class="num">${T.pf == null ? '—' : T.pf === Infinity ? '∞' : T.pf.toFixed(2)}</b><small>gross profit ÷ gross loss</small></div>
      <div><span>Start balance${view === 'all' ? ' (all)' : ''}</span><button class="linkb num" id="trStart">${money(T.start)}</button></div>`;
    $('#trBuy').innerHTML = `Buy ${esc(sym)}${q ? ` <small class="num">${pxf(q.p)}</small>` : ''}`;
    $('#trSell').innerHTML = `Sell ${esc(sym)}${q ? ` <small class="num">${pxf(q.p)}</small>` : ''}`;
    $('#trFilt').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.f === filter));
    const np = pending().length;
    $('#trNote').textContent = (np ? `${np} pending order${np > 1 ? 's' : ''}: filled when the price reaches the order price, cancelled after ${EXPIRY_DAYS} trading days. ` : '') + (T.missing ? 'Some open positions have no current price yet. Add a Finnhub key in Settings for prices of symbols that are not on the chart.' : '');
    $('#trDay').value = day; $('#trDayX').hidden = !day;
    if (!list.length) { $('#trRows').innerHTML = `<div class="empty">${trades.length ? (day ? 'No trades entered on this day with this ledger and filter.' : 'Nothing here with this ledger and filter.') : 'No paper trades yet. Use Buy or Sell to open one at the current price.'}</div>`; return; }
    const sh = (k, txt, c = '', tip = '') => `<th class="sortable ${c}${sortBy.k === k ? ' sorted' : ''}" data-sort="${k}" title="${tip ? tip + '. ' : ''}Click to sort">${txt}${sortBy.k === k ? (sortBy.d < 0 ? ' ▼' : ' ▲') : ''}</th>`;
    const head = '<tr>' + sh('sym', 'Symbol') + '<th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Invested</th>' + sh('date', 'Entered') + '<th class="r">Stop</th><th class="r">Target</th>' + sh('win', 'At target', 'r', 'Profit if the take profit is hit') + sh('loss', 'At stop', 'r', 'Loss if the stop loss is hit') + sh('rr', 'Reward/risk', 'r', 'Planned profit ÷ planned loss') + '<th class="r">Exit / now</th><th>Exited</th><th class="r">P/L</th><th class="r">%</th><th></th></tr>';
    const row = t => {
      const pend = isPend(t), isOpen = pend || t.exit == null && !t.void, q = isOpen ? priceOf(t.sym) : null;
      const now = isOpen ? q && q.p : t.exit;
      const pl = pend || t.void ? null : isOpen ? (q ? pnl(t, q.p) : null) : t.pl;
      const px = t.entry ?? t.order?.px;
      const pct = pl == null ? null : pl / (t.entry * t.qty) * 100;
      const acts = pend ? `<button class="btn sm" data-cx="${t.id}">Cancel order</button>`
        : isOpen ? `<button class="btn sm" data-ed="${t.id}">Edit</button><button class="btn sm primary" data-cl="${t.id}">Close</button>` : `<button class="btn sm ghost" data-del="${t.id}" aria-label="Delete record">✕</button>`;
      const entryTxt = pend || (t.void && t.order) ? `<small class="muted">${t.order.type}</small> ${pxf(t.order.px)}` : pxf(t.entry) + (t.order ? ` <small class="muted" title="${t.order.type} order at ${pxf(t.order.px)}">${t.order.type}</small>` : t.own ? ' <small class="muted" title="Entered at your own price">own</small>' : '');
      const enteredTxt = pend || t.void ? `<span class="muted">placed</span> ${when(t.order?.placedT)}` : when(t.entryT);
      const exitedTxt = pend ? `<span class="pendTag">Pending</span><small class="muted"> · expires ${nyWhen(t.order.exp)}</small>`
        : t.void ? `<span class="muted">${REASON[t.reason] || ''}</span>`
        : isOpen ? '<span class="muted">open</span>' : `${when(t.exitT)}<small class="muted"> · ${REASON[t.reason] || ''}</small>`;
      const tag = t.idea ? `<small class="muted ideaTag" title="From the scanner's ideas of ${esc(t.idea.asOf || '')}">${esc(t.idea.setupName || '')}${t.idea.score != null ? ' · ' + t.idea.score : ''}</small>` : '';
      const P = plan(t);
      const stag = view === 'all' && strats().length > 1 ? `<small class="stratTag">${esc(stratName(stratOf(t)))}</small>` : '';
      const pw = P.win == null ? '—' : `<span class="up">${signed(P.win)}</span>`, pls = P.loss == null ? '—' : `<span class="down">${signed(P.loss)}</span>`;
      const prr = P.rr == null ? '—' : P.rr.toFixed(2);
      return { t, isOpen, pend, now, pl, pct, px, acts, entryTxt, enteredTxt, exitedTxt, tag: stag + tag, pw, pls, prr };
    };
    const rows = list.map(row);
    const table = `<table class="tr"><thead>${head}</thead><tbody>${rows.map(({ t, isOpen, pend, now, pl, pct, px, acts, entryTxt, enteredTxt, exitedTxt, tag, pw, pls, prr }) => `
      <tr class="${pend ? 'pend' : isOpen ? 'open' : t.void ? 'void' : ''}"><td><button class="linkb sym" data-go="${esc(t.sym)}">${esc(t.sym)}</button>${tag}</td>
      <td><span class="side ${t.side}">${t.side === 'long' ? 'Long' : 'Short'}</span></td>
      <td class="r num">${t.qty}</td><td class="r num nw">${entryTxt}</td><td class="r num nw">${pend || t.void ? '<span class="muted">≈ </span>' : ''}${money(px * t.qty)}</td><td class="nw">${enteredTxt}</td>
      <td class="r num">${pxf(t.sl)}</td><td class="r num">${pxf(t.tp)}</td><td class="r num nw">${pw}</td><td class="r num nw">${pls}</td><td class="r num">${prr}</td>
      <td class="r num">${pxf(now)}${isOpen ? ' <small class="muted">now</small>' : ''}</td>
      <td class="nw">${exitedTxt}</td>
      <td class="r num ${cls(pl)}">${pl == null ? '—' : signed(pl)}${isOpen && pl != null ? '<small class="muted"> open</small>' : ''}</td>
      <td class="r num ${cls(pl)}">${pct == null ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'}</td>
      <td><div class="acts">${acts}</div></td></tr>`).join('')}</tbody></table>`;
    const cards = rows.map(({ t, isOpen, pend, now, pl, pct, px, acts, enteredTxt, exitedTxt, tag, pw, pls, prr }) => `
      <div class="tcard ${pend ? 'pend' : isOpen ? 'open' : t.void ? 'void' : ''}">
        <div class="l1"><button class="linkb sym" data-go="${esc(t.sym)}">${esc(t.sym)}</button><span class="side ${t.side}">${t.side === 'long' ? 'Long' : 'Short'} ${t.qty}</span>${tag}
          <b class="num ${cls(pl)}">${pend ? '<span class="pendTag">Pending</span>' : pl == null ? '—' : signed(pl)}</b></div>
        ${pend || t.void
          ? `<div class="l2"><span>${t.side === 'long' ? 'Buy' : 'Short'} ${t.order.type} <b class="num">${pxf(t.order.px)}</b> · ≈ <b class="num">${money(px * t.qty)}</b> · ${enteredTxt}</span></div>
             <div class="l2"><span>${pend ? `Now <b class="num">${pxf(now)}</b> · expires ${nyWhen(t.order.exp)}` : exitedTxt}</span></div>`
          : `<div class="l2"><span>In <b class="num">${pxf(t.entry)}</b> · <b class="num">${money(t.entry * t.qty)}</b> · ${when(t.entryT)}</span><span class="num ${cls(pl)}">${pct == null ? '' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'}${isOpen ? ' open' : ''}</span></div>
             <div class="l2"><span>${isOpen ? `Now <b class="num">${pxf(now)}</b>` : `Out <b class="num">${pxf(t.exit)}</b> · ${when(t.exitT)} · ${REASON[t.reason] || ''}`}</span></div>`}
        <div class="l2"><span>Target ${pxf(t.tp)} → ${pw} · Stop ${pxf(t.sl)} → ${pls}</span><span class="muted">R/R ${prr}</span></div>
        <div class="l3"><span></span><span class="acts">${acts}</span></div>
      </div>`).join('');
    $('#trRows').innerHTML = `<div class="scroll trWide">${table}</div><div class="trCards">${cards}</div>`;
  }

  // ---- chart lines and markers for the symbol on the chart ----
  function drawChart() {
    for (const l of lines) candle.removePriceLine(l);
    lines = [];
    const sym = ctx.getSym(), th = ctx.theme();
    const dotted = LC.LineStyle.SparseDotted ?? LC.LineStyle.Dotted;
    for (const t of pending().filter(t => t.sym === sym)) {
      const L = `${t.side === 'long' ? 'Buy' : 'Short'} ${t.order.type} ${t.qty}`;
      lines.push(candle.createPriceLine({ price: t.order.px, color: th.accent, lineWidth: 1, lineStyle: dotted, axisLabelVisible: true, title: L }));
      if (t.sl != null) lines.push(candle.createPriceLine({ price: t.sl, color: th.down, lineWidth: 1, lineStyle: dotted, axisLabelVisible: true, title: 'Stop (pending)' }));
      if (t.tp != null) lines.push(candle.createPriceLine({ price: t.tp, color: th.up, lineWidth: 1, lineStyle: dotted, axisLabelVisible: true, title: 'Target (pending)' }));
    }
    if (ideaView && ideaView.sym === sym) {
      const I = ideaView;
      lines.push(candle.createPriceLine({ price: I.entry, color: th.text, lineWidth: 1, lineStyle: LC.LineStyle.LargeDashed, axisLabelVisible: true, title: `Idea ${I.side === 'long' ? 'buy' : 'short'} ${I.order}` }));
      lines.push(candle.createPriceLine({ price: I.stop, color: th.down, lineWidth: 1, lineStyle: LC.LineStyle.LargeDashed, axisLabelVisible: true, title: 'Idea stop' }));
      lines.push(candle.createPriceLine({ price: I.target, color: th.up, lineWidth: 1, lineStyle: LC.LineStyle.LargeDashed, axisLabelVisible: true, title: 'Idea target' }));
    }
    for (const t of open().filter(t => t.sym === sym)) {
      const L = t.side === 'long' ? 'Long' : 'Short';
      lines.push(candle.createPriceLine({ price: t.entry, color: th.accent, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: `${L} ${t.qty}` }));
      if (t.sl != null) lines.push(candle.createPriceLine({ price: t.sl, color: th.down, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: 'Stop' }));
      if (t.tp != null) lines.push(candle.createPriceLine({ price: t.tp, color: th.up, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: 'Target' }));
    }
    const bars = ctx.getBars();
    if (!markers) markers = LC.createSeriesMarkers(candle, []);
    if (!bars.length) { markers.setMarkers([]); return; }
    const off = ctx.nyOff();
    const barAt = ms => { // bar that contains this real time
      const t = ms / 1000 + off;
      if (t < bars[0].time) return null;
      let lo = 0, hi = bars.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].time <= t) lo = m; else hi = m - 1; }
      return bars[lo].time;
    };
    const ms = [];
    for (const t of trades.filter(t => t.sym === sym && t.entryT && !t.void && !t.pending)) {
      const a = barAt(t.entryT);
      if (a != null) ms.push({ time: a, position: t.side === 'long' ? 'belowBar' : 'aboveBar', shape: t.side === 'long' ? 'arrowUp' : 'arrowDown', color: t.side === 'long' ? th.up : th.down, text: `${t.side === 'long' ? 'Buy' : 'Short'} ${t.qty}` });
      if (t.exit != null) {
        const z = barAt(t.exitT);
        if (z != null) ms.push({ time: z, position: t.side === 'long' ? 'aboveBar' : 'belowBar', shape: 'circle', color: t.pl >= 0 ? th.up : th.down, text: `Exit ${signed(t.pl)}` });
      }
    }
    ms.sort((x, y) => x.time - y.time);
    markers.setMarkers(ms);
  }

  function refresh() { render(); drawChart(); ctx.onChange(); }

  // ---- order ticket ----
  // pre (optional): { sym, kind: 'market'|'limit'|'stop', px, sl, tp, qty, idea: {setup, setupName, score, asOf} }
  function ticket(side, pre = {}) {
    const sym = pre.sym || ctx.getSym(), my = ++gen;
    let mode = pre.qty ? 'shares' : store.get('tkMode', 'shares');
    let kind = pre.kind || 'market';
    let sz = store.get('tkSize', { shares: 10, amount: 5000 });
    const idea = pre.idea || null;
    if (!priceOf(sym) && ctx.fetchPx) ctx.fetchPx(sym);
    let strat = pre.strat || (view !== 'all' ? view : lastStrat());
    const stratOpts = () => strats().map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('') + '<option value="__new">+ New strategy…</option>';
    const body = openSheet(`Paper trade · ${sym}`, `
      <div class="tk">
        <div class="field stratField"><label for="tkStrat">Strategy (ledger)</label><select id="tkStrat">${stratOpts()}</select></div>
        ${idea ? `<div class="ideaNote small">From the scanner: <b>${esc(idea.setupName)}</b>${idea.score != null ? ` · score ${idea.score}` : ''} · scan of ${esc(idea.asOf || '')}</div>` : ''}
        <div class="tkPx"><b id="tkPx" class="num">—</b><span id="tkSrc" class="muted small"></span></div>
        <div class="seg two" id="tkSide"><button data-s="long" class="buy">Buy (long)</button><button data-s="short" class="sell">Sell (short)</button></div>
        <div class="field"><label>Order</label>
          <div class="seg four" id="tkKind"><button data-k="market">Market</button><button data-k="own">Own price</button><button data-k="limit">Limit</button><button data-k="stop">Stop entry</button></div>
          <div id="tkEntBox"><input id="tkEnt" type="number" inputmode="decimal" step="any" placeholder="Order price">
          <div class="small muted" id="tkKindHelp"></div></div></div>
        <div class="field"><label>Size</label>
          <div class="seg" id="tkMode"><button data-m="shares">Shares</button><button data-m="amount">Amount $</button></div>
          <input id="tkSize" type="number" inputmode="decimal" min="0" step="any">
          <div class="chips sm"><button data-risk="0.5">Risk 0.5%</button><button data-risk="1">Risk 1%</button><button data-risk="2">Risk 2%</button></div>
          <div class="small muted" id="tkCalc"></div></div>
        <div class="field"><label for="tkSl">Stop loss (price, optional)</label><input id="tkSl" type="number" inputmode="decimal" step="any" placeholder="none">
          <div class="chips sm" data-for="tkSl">${[1, 2, 5].map(v => `<button data-p="${v}">${v}%</button>`).join('')}<button data-p="0">none</button></div></div>
        <div class="field"><label for="tkTp">Take profit (price, optional)</label><input id="tkTp" type="number" inputmode="decimal" step="any" placeholder="none">
          <div class="chips sm" data-for="tkTp">${[2, 5, 10].map(v => `<button data-p="${v}">${v}%</button>`).join('')}<button data-p="0">none</button></div></div>
        <div class="small" id="tkRisk"></div>
        <div class="small" id="tkErr" style="color:var(--down)"></div>
        <button class="btn primary big" id="tkGo"></button>
        <p class="small muted" id="tkFoot"></p>
      </div>`);
    const $b = s => body.querySelector(s);
    const num = el => { const v = parseFloat(el.value); return isFinite(v) && v > 0 ? v : null; };
    // the price the order is expected to fill at: current price now, or the order price
    const refPx = () => { if (kind === 'market') { const q = priceOf(sym); return q && q.p; } return num($b('#tkEnt')); };
    const calc = () => {
      const q = priceOf(sym), cur = q && q.p, px = refPx(), long = side === 'long';
      $b('#tkPx').textContent = cur ? pxf(cur) : 'No price yet';
      $b('#tkSrc').textContent = q ? (q.src === 'live' ? 'live' : q.src) + ' · ' + new Date(q.ms).toLocaleTimeString() : '';
      body.querySelectorAll('#tkSide button').forEach(b => b.classList.toggle('on', b.dataset.s === side));
      body.querySelectorAll('#tkMode button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      body.querySelectorAll('#tkKind button').forEach(b => b.classList.toggle('on', b.dataset.k === kind));
      $b('#tkEntBox').hidden = kind === 'market';
      $b('#tkKindHelp').textContent = kind === 'own' ? `Records the trade now at the price you enter, e.g. a fill you got elsewhere. Stop loss and take profit are watched from now on.`
        : kind === 'limit' ? `${long ? 'Buys' : 'Shorts'} only at this price or better (${long ? 'at or below' : 'at or above'} it).`
        : kind === 'stop' ? `${long ? 'Buys' : 'Shorts'} when the price ${long ? 'rises to' : 'falls to'} this level (breakout entry).` : '';
      const v = num($b('#tkSize'));
      let qty = null, err = '';
      if (!px) err = kind === 'market' ? 'No current price for ' + sym + ' yet. Wait a moment, or use a limit / stop order.' : kind === 'own' ? 'Enter your entry price.' : 'Enter the order price.';
      else if (!v) err = 'Enter a size.';
      else if (mode === 'shares') qty = Math.round(v * 10000) / 10000;
      else { qty = Math.floor(v / px); if (qty < 1) err = 'That amount buys less than one share.'; }
      $b('#tkCalc').textContent = px && qty ? (mode === 'shares' ? `≈ ${money(qty * px)}` : `= ${qty} shares ≈ ${money(qty * px)}`) : '';
      const sl = num($b('#tkSl')), tp = num($b('#tkTp'));
      const what = kind === 'market' ? 'the current price' : kind === 'own' ? 'your entry price' : 'the order price';
      if (!err && sl != null && (long ? sl >= px : sl <= px)) err = `Stop loss must be ${long ? 'below' : 'above'} ${what} for a ${long ? 'buy' : 'short'}.`;
      if (!err && tp != null && (long ? tp <= px : tp >= px)) err = `Take profit must be ${long ? 'above' : 'below'} ${what} for a ${long ? 'buy' : 'short'}.`;
      if (!err && kind === 'own' && cur) {
        const hit = sl != null && (long ? cur <= sl : cur >= sl) ? 'stop loss' : tp != null && (long ? cur >= tp : cur <= tp) ? 'take profit' : '';
        if (hit) $b('#tkKindHelp').textContent += ` Note: the current price (${pxf(cur)}) is already past your ${hit}, so the trade will close at the next price update.`;
      }
      if (!err && (kind === 'limit' || kind === 'stop') && cur) {
        const now = kind === 'limit' ? (long ? cur <= px : cur >= px) : (long ? cur >= px : cur <= px);
        if (now) $b('#tkKindHelp').textContent += ` The price is already there, so it will probably fill right away.`;
      }
      const risk = sl != null && qty ? Math.abs(px - sl) * qty : null, rew = tp != null && qty ? Math.abs(tp - px) * qty : null;
      const eq = totals(strat).equity;
      $b('#tkRisk').innerHTML = [risk != null ? `Risk <b class="down">${money(risk)}</b> <small class="muted">(${(risk / eq * 100).toFixed(2)}% of equity)</small>` : '', rew != null ? `Reward <b class="up">${money(rew)}</b>` : '', risk && rew ? `Reward/risk <b>${(rew / risk).toFixed(2)}</b>` : ''].filter(Boolean).join(' · ');
      $b('#tkErr').textContent = err;
      const go = $b('#tkGo');
      go.disabled = !!err;
      go.className = 'btn big ' + (long ? 'buyB' : 'sellB');
      const verb = long ? 'Buy' : 'Sell short';
      go.textContent = !(qty && px) ? verb : kind === 'market' ? `${verb} ${qty} ${sym} at ${pxf(px)}` : kind === 'own' ? `${verb} ${qty} ${sym} at ${pxf(px)} (own price)` : `Place ${long ? 'buy' : 'short'} ${kind} · ${qty} ${sym} at ${pxf(px)}`;
      if (qty && px) go.textContent += ` · ${stratName(strat)}`;
      $b('#tkFoot').textContent = kind === 'market'
        ? 'Paper trade: filled instantly at the price shown, no fees. Stops are checked while the app is open, and when it reopens from the candles.'
        : kind === 'own' ? 'Paper trade: recorded now at your price, no fees. Stop loss and take profit are checked from now on, while the app is open and from the candles when it reopens.'
        : `Pending order: fills when the price reaches ${pxf(px)} during market hours. Cancelled if not filled by ${nyWhen(expiryFrom(Date.now()))}. Checked while the app is open, and from the candles when it reopens.`;
      return { px, qty, sl, tp, err };
    };
    $b('#tkSize').value = pre.qty || sz[mode];
    if (pre.px) $b('#tkEnt').value = pre.px;
    if (pre.sl) $b('#tkSl').value = pre.sl;
    if (pre.tp) $b('#tkTp').value = pre.tp;
    $b('#tkStrat').value = strat;
    $b('#tkStrat').onchange = async e => {
      if (e.target.value !== '__new') { strat = e.target.value; return calc(); }
      // creating a strategy uses the dialog, so the ticket is reopened afterwards with what was typed
      const keep = { ...pre, sym, kind, px: num($b('#tkEnt')) || pre.px, sl: num($b('#tkSl')), tp: num($b('#tkTp')), qty: mode === 'shares' ? num($b('#tkSize')) : pre.qty };
      const id = await newStrategy(true);
      ticket(side, { ...keep, strat: id || strat });
    };
    body.oninput = calc;
    body.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.s) side = b.dataset.s;
      if (b.dataset.k) { kind = b.dataset.k; if (kind !== 'market' && !num($b('#tkEnt'))) { const q = priceOf(sym); if (q) $b('#tkEnt').value = pxf(q.p); } }
      if (b.dataset.m && b.dataset.m !== mode) { mode = b.dataset.m; $b('#tkSize').value = sz[mode]; }
      if (b.dataset.risk) {
        const px = refPx(), sl = num($b('#tkSl'));
        if (!px || !sl) { $b('#tkErr').textContent = 'Set the stop loss first: the size is worked out from the distance to the stop.'; return; }
        const eq = totals(strat).equity, per = Math.abs(px - sl);
        let n = Math.floor(eq * +b.dataset.risk / 100 / per);
        const cap = Math.floor(eq * 0.25 / px);
        if (n > cap) { n = cap; toast('Size capped at 25% of equity'); }
        mode = 'shares'; $b('#tkSize').value = Math.max(n, 0);
      }
      if (b.dataset.p != null && b.closest('[data-for]')) {
        const inp = $b('#' + b.closest('[data-for]').dataset.for), px = refPx(), pc = +b.dataset.p;
        if (!pc || !px) inp.value = '';
        else {
          const isSl = inp.id === 'tkSl', down = (side === 'long') === isSl;
          inp.value = (px * (1 + (down ? -pc : pc) / 100)).toFixed(px < 1 ? 4 : 2);
        }
      }
      if (b.id === 'tkGo') {
        const o = calc(); if (o.err) return;
        if (!pre.qty) { sz[mode] = num($b('#tkSize')); store.set('tkSize', sz); store.set('tkMode', mode); }
        const now = Date.now();
        const tr = { id: uid(), sym, side, qty: o.qty, entry: null, entryT: null, sl: o.sl, tp: o.tp, exit: null, exitT: null, reason: null, pl: null, strat, stratName: stratName(strat) };
        store.set('tkStrat', strat);
        if (idea) tr.idea = idea;
        if (kind === 'market' || kind === 'own') { tr.entry = o.px; tr.entryT = now; chk[tr.id] = now; if (kind === 'own') tr.own = true; }
        else { tr.pending = true; tr.order = { type: kind, px: o.px, placedT: now, exp: expiryFrom(now) }; chk[tr.id] = now; }
        trades.push(tr); saveChk(); save();
        closeSheet();
        toast(kind === 'market' || kind === 'own' ? `Paper ${side === 'long' ? 'buy' : 'short'}: ${tr.qty} ${sym} at ${pxf(tr.entry)}` : `Order placed: ${side === 'long' ? 'buy' : 'short'} ${kind} ${tr.qty} ${sym} at ${pxf(o.px)}`);
        refresh();
        if (kind !== 'market' && ctx.fetchPx) ctx.fetchPx(sym);
        return;
      }
      calc();
    };
    calc();
    const tick = setInterval(() => { if (my !== gen || $('#sheet').hidden || !body.querySelector('#tkPx')) return clearInterval(tick); if (document.activeElement?.tagName !== 'INPUT') calc(); }, 1000);
  }

  function edit(tr) {
    const my = ++gen;
    const body = openSheet(`${tr.sym} · ${tr.side === 'long' ? 'Long' : 'Short'} ${tr.qty}`, `
      <div class="tk">
        <p class="small muted">Entered at <b class="num">${pxf(tr.entry)}</b> · ${when(tr.entryT)}</p>
        <div class="tkPx"><b id="edPx" class="num">—</b><span id="edPl" class="small"></span></div>
        <div class="field"><label for="edSl">Stop loss</label><input id="edSl" type="number" inputmode="decimal" step="any" placeholder="none" value="${tr.sl ?? ''}"></div>
        <div class="field"><label for="edTp">Take profit</label><input id="edTp" type="number" inputmode="decimal" step="any" placeholder="none" value="${tr.tp ?? ''}"></div>
        <div class="small" id="edErr" style="color:var(--down)"></div>
        <div class="btnRow"><button class="btn primary" id="edSave">Save stop / target</button><button class="btn ${tr.side === 'long' ? 'sellB' : 'buyB'}" id="edClose">Close position now</button></div>
      </div>`);
    const $b = s => body.querySelector(s);
    const upd = () => {
      if (!$b('#edPx')) return false;
      const q = priceOf(tr.sym);
      $b('#edPx').textContent = q ? pxf(q.p) : 'No price';
      const pl = q ? pnl(tr, q.p) : null;
      $b('#edPl').innerHTML = pl == null ? '' : `<span class="${cls(pl)}">${signed(pl)} open</span>`;
      return true;
    };
    upd();
    const tick = setInterval(() => { if (my !== gen || $('#sheet').hidden || !upd()) clearInterval(tick); }, 1000);
    $b('#edSave').onclick = () => {
      const v = id => { const x = parseFloat($b(id).value); return isFinite(x) && x > 0 ? x : null; };
      const sl = v('#edSl'), tp = v('#edTp'), q = priceOf(tr.sym), long = tr.side === 'long';
      let err = '';
      if (q && sl != null && (long ? sl >= q.p : sl <= q.p)) err = `Stop loss must be ${long ? 'below' : 'above'} the current price.`;
      if (q && tp != null && (long ? tp <= q.p : tp >= q.p)) err = `Take profit must be ${long ? 'above' : 'below'} the current price.`;
      if (err) { $b('#edErr').textContent = err; return; }
      tr.sl = sl; tr.tp = tp; save(); closeSheet(); toast('Stop / target saved'); refresh();
    };
    $b('#edClose').onclick = () => closeNow(tr);
  }

  async function closeNow(tr) {
    const q = priceOf(tr.sym);
    if (!q) return toast('No current price for ' + tr.sym + ' yet');
    const pl = pnl(tr, q.p);
    if (!(await confirmBox(`Close ${tr.side} ${tr.qty} ${tr.sym} at about ${pxf(q.p)}? Result: ${signed(pl)}.`, 'Close position'))) return;
    const now = priceOf(tr.sym); // price may have moved while the dialog was open
    finish(tr, now.p, Date.now(), 'manual'); save();
    toast(`Closed ${tr.sym} at ${pxf(now.p)}: ${signed(tr.pl)}`);
  }

  // ---- screen events ----
  $('#trBuy').onclick = () => ticket('long');
  $('#trSell').onclick = () => ticket('short');
  $('#trRen').onclick = () => { if (view !== 'all') rename(view); };
  $('#trDay').onchange = e => { day = e.target.value || ''; render(); };
  $('#trDayX').onclick = () => { day = ''; render(); };
  $('#trSort').onchange = e => { const [k, d] = e.target.value.split(','); setSort(k, +d); };
  // click a column title: sort by it (biggest first), click again to flip, a third time back to the usual order
  $('#trRows').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]'); if (!th) return;
    const k = th.dataset.sort;
    const first = k === 'sym' ? 1 : -1; // symbols start A → Z, numbers and dates biggest first
    if (sortBy.k !== k) setSort(k, first); else if (sortBy.d === first) setSort(k, -first); else setSort('def', -1);
  });
  $('#trLedger').onchange = e => { view = e.target.value; store.set('trView', view); render(); drawChart(); };
  $('#trFilt').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; render(); } };
  $('#trScreen').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'trStart' || b.id === 'trStrats') { if (view === 'all' || b.id === 'trStrats') return manage(); return setStart(view); }
    if (b.id === 'trCsv') return csv();
    if (b.id === 'trReset') {
      const what = view === 'all' ? 'all paper trades (open and closed, every strategy)' : `all trades of the "${stratName(view)}" strategy`;
      if (await confirmBox(`Delete ${what} on all synced devices?`, 'Delete')) { trades = view === 'all' ? [] : trades.filter(t => stratOf(t) !== view); save(); refresh(); }
      return;
    }
    const id = b.dataset.ed || b.dataset.cl || b.dataset.del || b.dataset.cx, tr = trades.find(t => t.id === id);
    if (b.dataset.go) return ctx.openChart(b.dataset.go);
    if (!tr) return;
    if (b.dataset.ed) edit(tr);
    if (b.dataset.cl) closeNow(tr);
    if (b.dataset.cx && isPend(tr) && await confirmBox(`Cancel the ${tr.side === 'long' ? 'buy' : 'short'} ${tr.order.type} order for ${tr.qty} ${tr.sym} at ${pxf(tr.order.px)}?`, 'Cancel order')) { expire(tr, 'cancelled'); save(); }
    if (b.dataset.del && await confirmBox(`Delete this ${tr.sym} record from the ledger?`, 'Delete')) { trades = trades.filter(t => t !== tr); save(); refresh(); }
  });

  const parseMoney = v => { const n = parseFloat(String(v || '').replace(/[$,\s]/g, '')); return isFinite(n) && n > 0 ? n : null; };
  async function newStrategy(fromTicket) {
    const name = (await ctx.askText('New strategy', '', 'Strategy name, e.g. "Breakouts only" or "Pullbacks, score 75+"') || '').trim();
    if (!name) return null;
    if (strats().some(x => x.name.toLowerCase() === name.toLowerCase())) { toast('A strategy with this name already exists'); return null; }
    const start = parseMoney(await ctx.askText('Starting balance', '100000', `Starting balance for "${name}" ($)`)) || 100000;
    const id = uid();
    acct.strats.push({ id, name, start }); saveAcct(); render();
    toast(`Strategy "${name}" created`);
    if (!fromTicket) manage();
    return id;
  }
  async function rename(id) {
    const x = strats().find(x => x.id === id); if (!x) return;
    const name = (await ctx.askText('Rename strategy', x.name, 'Strategy name') || '').trim().slice(0, 40);
    if (!name) return;
    if (strats().some(s => s !== x && s.name.toLowerCase() === name.toLowerCase())) return toast('Another strategy already has this name');
    x.name = name; x.ed = Date.now(); delete x.auto; saveAcct(); render();
    toast(`Renamed to "${name}"`);
  }
  async function setStart(id) {
    const x = strats().find(x => x.id === id); if (!x) return;
    const n = parseMoney(await ctx.askText('Starting balance', String(x.start), `Starting balance for "${x.name}" ($)`));
    if (n) { x.start = n; x.ed = Date.now(); delete x.auto; saveAcct(); }
    render();
  }
  function manage() {
    const body = openSheet('Strategies', `
      <p class="small muted">Each strategy has its own ledger, starting balance and results. Choose the strategy in the order ticket before each trade.</p>
      <div class="strats">${strats().map(x => {
        const T = totals(x.id), n = trades.filter(t => stratOf(t) === x.id), live = n.filter(t => isOpen(t) || isPend(t)).length;
        return `<div class="strat" data-id="${esc(x.id)}">
          <div class="l1"><b>${esc(x.name)}</b><span class="num ${cls(T.equity - T.start)}">${money(T.equity)}</span></div>
          <div class="small muted">Start ${money(x.start)} · ${n.length} trade${n.length === 1 ? '' : 's'}${live ? ` (${live} open or pending)` : ''} · win rate ${T.closed ? Math.round(T.wins / T.closed * 100) + '%' : '—'} · profit factor ${T.pf == null ? '—' : T.pf === Infinity ? '∞' : T.pf.toFixed(2)}</div>
          <div class="btnRow"><button class="btn sm" data-sv="${esc(x.id)}">Show ledger</button><button class="btn sm" data-sr="${esc(x.id)}">Rename</button><button class="btn sm" data-ss="${esc(x.id)}">Starting balance</button>${strats().length > 1 ? `<button class="btn sm danger" data-sd="${esc(x.id)}">Delete</button>` : ''}</div>
        </div>`; }).join('')}</div>
      <div class="btnRow"><button class="btn primary" id="stNew">+ New strategy</button></div>`);
    body.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'stNew') return newStrategy(false);
      const id = b.dataset.sv || b.dataset.sr || b.dataset.ss || b.dataset.sd, x = strats().find(s => s.id === id); if (!x) return;
      if (b.dataset.sv) { view = id; store.set('trView', view); closeSheet(); ctx.showTrades(); return render(); }
      if (b.dataset.sr) { await rename(id); return manage(); }
      if (b.dataset.ss) { await setStart(id); return manage(); }
      if (b.dataset.sd) {
        const mine = trades.filter(t => stratOf(t) === id);
        if (mine.some(t => isOpen(t) || isPend(t))) { toast('Close its open positions and cancel its orders first'); return manage(); }
        if (!(await confirmBox(`Delete the strategy "${x.name}"${mine.length ? ` and its ${mine.length} closed trade record${mine.length > 1 ? 's' : ''}` : ''} on all synced devices?`, 'Delete'))) return manage();
        trades = trades.filter(t => stratOf(t) !== id); acct.strats = acct.strats.filter(s => s !== x);
        if (view === id) { view = 'all'; store.set('trView', view); }
        saveAcct(); save(); refresh(); return manage();
      }
    };
  }

  function csv() {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const iso = ms => ms ? new Date(ms).toISOString() : '';
    const rows = [['Strategy', 'Symbol', 'Side', 'Qty', 'Order type', 'Order price', 'Order placed', 'Entry', 'Invested', 'Entry time', 'Stop', 'Target', 'P/L at target', 'P/L at stop', 'Reward/risk', 'Exit', 'Exit time', 'Exit reason', 'P/L', 'P/L %', 'Status', 'Idea setup', 'Idea score', 'Idea scan date']];
    for (const t of trades.filter(t => view === 'all' || stratOf(t) === view).sort((a, b) => placedAt(a) - placedAt(b))) {
      const filled = !t.pending && !t.void;
      const p = filled && t.exit == null ? priceOf(t.sym) : null;
      const pl = !filled ? '' : t.exit == null ? (p ? pnl(t, p.p) : '') : t.pl;
      const status = isPend(t) ? 'pending' : t.void ? t.reason : t.exit == null ? 'open' : 'closed';
      rows.push([stratName(stratOf(t)), t.sym, t.side, t.qty, t.order?.type || (t.own ? 'own price' : 'market'), t.order?.px ?? '', iso(t.order?.placedT), t.entry ?? '', filled ? (t.entry * t.qty).toFixed(2) : '', iso(t.entryT), t.sl ?? '', t.tp ?? '', ...(P => [P.win?.toFixed(2) ?? '', P.loss?.toFixed(2) ?? '', P.rr?.toFixed(2) ?? ''])(plan(t)), t.exit ?? (p ? p.p : ''), iso(t.exitT), REASON[t.reason] || '', pl === '' ? '' : pl.toFixed(2), pl === '' ? '' : (pl / (t.entry * t.qty) * 100).toFixed(2), status, t.idea?.setupName || '', t.idea?.score ?? '', t.idea?.asOf || '']);
    }
    const blob = new Blob([rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `paper-trades-${view === 'all' ? 'all' : stratName(view).replace(/[^\w-]+/g, '_')}-${new Date().toLocaleDateString('en-CA')}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // live P/L on the screen
  setInterval(() => { if (!$('#trScreen').hidden && !document.hidden) render(); }, 2000);

  return {
    setPx, checkBars, render, drawChart, ticket, refresh,
    openSymbols: () => [...new Set([...open(), ...pending()].map(t => t.sym))],
    equity: () => totals(view !== 'all' ? view : lastStrat()).equity,
    account: () => { const T = totals('all'); return { start: T.start, equity: T.equity }; },
    // results of trades opened from scanner ideas, grouped by setup (same shape as the scanner's stats)
    ideaStats: () => {
      const by = new Map();
      for (const t of trades.filter(t => t.idea)) { const k = `${t.idea.setupName} (${t.side})`; (by.get(k) || by.set(k, []).get(k)).push(t); }
      const r2 = v => Math.round(v * 100) / 100;
      return [...by.entries()].map(([key, l]) => {
        const filled = l.filter(t => t.entryT), expired = l.filter(t => t.void && !t.entryT);
        const closed = l.filter(t => t.exit != null && !t.void && t.sl != null).map(t => ({ ...t, r: t.pl / (Math.abs(t.entry - t.sl) * t.qty) }));
        const wins = closed.filter(t => t.r > 0), losses = closed.filter(t => t.r <= 0);
        const sum = a => a.reduce((s, t) => s + t.r, 0), gl = -sum(losses);
        return {
          key, placed: l.length, closed: closed.length,
          fillRate: filled.length + expired.length ? Math.round(filled.length / (filled.length + expired.length) * 100) : null,
          winRate: closed.length ? Math.round(wins.length / closed.length * 100) : null,
          avgR: closed.length ? r2(sum(closed) / closed.length) : null, totalR: r2(sum(closed)),
          avgWinR: wins.length ? r2(sum(wins) / wins.length) : null, avgLossR: losses.length ? r2(sum(losses) / losses.length) : null,
          profitFactor: gl > 0 ? r2(sum(wins) / gl) : null,
          avgDays: closed.length ? Math.round(closed.reduce((s, t) => s + (t.exitT - t.entryT) / 864e5, 0) / closed.length * 10) / 10 : null,
          pl: r2(l.filter(t => t.exit != null && !t.void).reduce((s, t) => s + t.pl, 0)),
        };
      }).sort((a, b) => b.closed - a.closed || b.placed - a.placed);
    },
    setIdea: v => { ideaView = v; drawChart(); },
    hasOpen: () => open().length > 0,
    // sync
    // strategies sync one by one, so a device that has not seen a new strategy cannot overwrite it
    syncGet: () => ({
      trades: Object.fromEntries(trades.map(t => [t.id, t])),
      acct: (({ strats: _s, ...rest }) => rest)(acct), // strategies travel only one by one, below
      strats: Object.fromEntries(strats().map((x, i) => [x.id, { name: x.name, start: x.start, ord: i, ...(x.ed ? { ed: x.ed } : {}), ...(x.auto ? { auto: true } : {}) }])),
    }),
    syncSet: (map, a, sm) => {
      trades = Object.values(map).filter(t => !t.del).map(({ t: _t, del, ...tr }) => tr).sort((x, y) => placedAt(x) - placedAt(y));
      store.set('trades', trades);
      const live = Object.entries(sm || {}).filter(([, x]) => !x.del).sort((p, q) => p[1].ord - q[1].ord || p[1].t - q[1].t);
      const legacy = (a && a.strats || []).filter(x => !x.auto);
      const list = live.length ? live.map(([id, x]) => {
        if (!x.auto) return { id, name: x.name, start: x.start, ...(x.ed ? { ed: x.ed } : {}) };
        const real = legacy.find(y => y.id === id); // the real name may still be in the older account block
        return real ? { id, name: real.name, start: real.start } : { id, name: x.name, start: x.start, auto: true };
      }) : a && a.strats && a.strats.length ? a.strats : strats();
      acct = fixAcct({ ...(a || acct), strats: list.map(x => ({ ...x })) });
      restore();
      store.set('acct', acct);
      if (view !== 'all' && !strats().some(x => x.id === view)) view = 'all';
      refresh();
    },
  };
}
