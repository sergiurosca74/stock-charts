// Paper trading: order ticket, open positions, stop loss / take profit, ledger.
// Nothing here talks to a broker. Prices come from the app's data feeds.

const uid = () => Math.random().toString(36).slice(2, 10);
export const pnl = (tr, px) => (tr.side === 'long' ? px - tr.entry : tr.entry - px) * tr.qty;
const REASON = { manual: 'Closed by you', sl: 'Stop loss', tp: 'Take profit' };

export function initTrading(ctx) {
  const { $, esc, store, openSheet, closeSheet, confirmBox, toast, LC, candle, syncSoon } = ctx;
  let trades = store.get('trades', []);
  let acct = store.get('acct', { start: 100000 });
  const chk = store.get('trchk', {}); // id -> last time (ms) prices were checked for stops (local only)
  const lastPx = new Map();           // sym -> { p, ms, src }
  let filter = 'all';
  let lines = [], markers = null, gen = 0; // gen: which dialog is current

  const save = () => { store.set('trades', trades); syncSoon(); };
  const saveChk = () => store.set('trchk', chk);
  const open = () => trades.filter(t => t.exit == null);
  const money = v => (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = v => (v >= 0 ? '+' : '-') + money(Math.abs(v)).replace('-', '');
  const pxf = v => v == null ? '—' : v.toFixed(v < 1 ? 4 : 2);
  const when = ms => ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const cls = v => v > 0 ? 'up' : v < 0 ? 'down' : '';

  // ---- prices ----
  function setPx(sym, p, ms, src) {
    if (!(p > 0)) return;
    const o = lastPx.get(sym);
    if (o && o.ms > ms) return;
    lastPx.set(sym, { p, ms, src });
    checkStops(sym, p, ms);
  }
  function priceOf(sym) {
    const o = lastPx.get(sym);
    if (o) return o;
    if (sym === ctx.getSym()) { const b = ctx.getBars(); if (b.length) return { p: b[b.length - 1].close, ms: Date.now(), src: 'last candle' }; }
    return null;
  }

  // ---- stops while prices stream in ----
  function checkStops(sym, p, ms) {
    let hit = false;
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

  function finish(tr, px, ms, reason) {
    tr.exit = px; tr.exitT = ms; tr.reason = reason;
    tr.pl = Math.round(pnl(tr, px) * 100) / 100;
    delete chk[tr.id]; saveChk();
    if (reason !== 'manual') toast(`${REASON[reason]}: ${tr.sym} ${tr.side} ${tr.qty} closed at ${pxf(px)} (${signed(tr.pl)})`);
    refresh();
  }

  // ---- totals ----
  function totals() {
    let real = 0, unreal = 0, wins = 0, closed = 0, missing = 0;
    for (const t of trades) {
      if (t.exit != null) { real += t.pl; closed++; if (t.pl > 0) wins++; }
      else { const q = priceOf(t.sym); if (q) unreal += pnl(t, q.p); else missing++; }
    }
    return { real, unreal, wins, closed, missing, equity: acct.start + real + unreal };
  }

  // ---- screen ----
  function render() {
    const box = $('#trScreen');
    if (box.hidden) return;
    const T = totals(), sym = ctx.getSym(), q = priceOf(sym);
    const list = trades.filter(t => filter === 'all' || (filter === 'open' ? t.exit == null : t.exit != null))
      .sort((a, b) => (a.exit == null) - (b.exit == null) || (b.exitT || b.entryT) - (a.exitT || a.entryT))
      .sort((a, b) => (b.exit == null) - (a.exit == null));
    $('#trSum').innerHTML = `
      <div><span>Equity</span><b class="num">${money(T.equity)}</b></div>
      <div><span>Open P/L</span><b class="num ${cls(T.unreal)}">${signed(T.unreal)}</b></div>
      <div><span>Closed P/L</span><b class="num ${cls(T.real)}">${signed(T.real)}</b></div>
      <div><span>Win rate</span><b class="num">${T.closed ? Math.round(T.wins / T.closed * 100) + '%' : '—'}</b><small>${T.closed} closed</small></div>
      <div><span>Start balance</span><button class="linkb num" id="trStart">${money(acct.start)}</button></div>`;
    $('#trBuy').innerHTML = `Buy ${esc(sym)}${q ? ` <small class="num">${pxf(q.p)}</small>` : ''}`;
    $('#trSell').innerHTML = `Sell ${esc(sym)}${q ? ` <small class="num">${pxf(q.p)}</small>` : ''}`;
    $('#trFilt').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.f === filter));
    $('#trNote').textContent = T.missing ? 'Some open positions have no current price yet. Add a Finnhub key in Settings for prices of symbols that are not on the chart.' : '';
    if (!list.length) { $('#trRows').innerHTML = `<div class="empty">${trades.length ? 'Nothing here with this filter.' : 'No paper trades yet. Use Buy or Sell to open one at the current price.'}</div>`; return; }
    const head = '<tr><th>Symbol</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Invested</th><th>Entered</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Exit / now</th><th>Exited</th><th class="r">P/L</th><th class="r">%</th><th></th></tr>';
    const row = t => {
      const isOpen = t.exit == null, q = isOpen ? priceOf(t.sym) : null;
      const now = isOpen ? q && q.p : t.exit;
      const pl = isOpen ? (q ? pnl(t, q.p) : null) : t.pl;
      const pct = pl == null ? null : pl / (t.entry * t.qty) * 100;
      const acts = isOpen ? `<button class="btn sm" data-ed="${t.id}">Edit</button><button class="btn sm primary" data-cl="${t.id}">Close</button>` : `<button class="btn sm ghost" data-del="${t.id}" aria-label="Delete record">✕</button>`;
      return { t, isOpen, now, pl, pct, acts };
    };
    const rows = list.map(row);
    const table = `<table class="tr"><thead>${head}</thead><tbody>${rows.map(({ t, isOpen, now, pl, pct, acts }) => `
      <tr class="${isOpen ? 'open' : ''}"><td><button class="linkb sym" data-go="${esc(t.sym)}">${esc(t.sym)}</button></td>
      <td><span class="side ${t.side}">${t.side === 'long' ? 'Long' : 'Short'}</span></td>
      <td class="r num">${t.qty}</td><td class="r num">${pxf(t.entry)}</td><td class="r num nw">${money(t.entry * t.qty)}</td><td class="nw">${when(t.entryT)}</td>
      <td class="r num">${pxf(t.sl)}</td><td class="r num">${pxf(t.tp)}</td>
      <td class="r num">${pxf(now)}${isOpen ? ' <small class="muted">now</small>' : ''}</td>
      <td class="nw">${isOpen ? '<span class="muted">open</span>' : `${when(t.exitT)}<small class="muted"> · ${REASON[t.reason] || ''}</small>`}</td>
      <td class="r num ${cls(pl)}">${pl == null ? '—' : signed(pl)}${isOpen && pl != null ? '<small class="muted"> open</small>' : ''}</td>
      <td class="r num ${cls(pl)}">${pct == null ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'}</td>
      <td><div class="acts">${acts}</div></td></tr>`).join('')}</tbody></table>`;
    const cards = rows.map(({ t, isOpen, now, pl, pct, acts }) => `
      <div class="tcard ${isOpen ? 'open' : ''}">
        <div class="l1"><button class="linkb sym" data-go="${esc(t.sym)}">${esc(t.sym)}</button><span class="side ${t.side}">${t.side === 'long' ? 'Long' : 'Short'} ${t.qty}</span>
          <b class="num ${cls(pl)}">${pl == null ? '—' : signed(pl)}</b></div>
        <div class="l2"><span>In <b class="num">${pxf(t.entry)}</b> · <b class="num">${money(t.entry * t.qty)}</b> · ${when(t.entryT)}</span><span class="num ${cls(pl)}">${pct == null ? '' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'}${isOpen ? ' open' : ''}</span></div>
        <div class="l2"><span>${isOpen ? `Now <b class="num">${pxf(now)}</b>` : `Out <b class="num">${pxf(t.exit)}</b> · ${when(t.exitT)} · ${REASON[t.reason] || ''}`}</span></div>
        <div class="l3"><span class="muted">Stop ${pxf(t.sl)} · Target ${pxf(t.tp)}</span><span class="acts">${acts}</span></div>
      </div>`).join('');
    $('#trRows').innerHTML = `<div class="scroll trWide">${table}</div><div class="trCards">${cards}</div>`;
  }

  // ---- chart lines and markers for the symbol on the chart ----
  function drawChart() {
    for (const l of lines) candle.removePriceLine(l);
    lines = [];
    const sym = ctx.getSym(), th = ctx.theme();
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
    for (const t of trades.filter(t => t.sym === sym)) {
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
  function ticket(side) {
    const sym = ctx.getSym(), my = ++gen;
    let mode = store.get('tkMode', 'shares');
    let sz = store.get('tkSize', { shares: 10, amount: 5000 });
    const body = openSheet(`Paper trade · ${sym}`, `
      <div class="tk">
        <div class="tkPx"><b id="tkPx" class="num">—</b><span id="tkSrc" class="muted small"></span></div>
        <div class="seg two" id="tkSide"><button data-s="long" class="buy">Buy (long)</button><button data-s="short" class="sell">Sell (short)</button></div>
        <div class="field"><label>Size</label>
          <div class="seg" id="tkMode"><button data-m="shares">Shares</button><button data-m="amount">Amount $</button></div>
          <input id="tkSize" type="number" inputmode="decimal" min="0" step="any">
          <div class="small muted" id="tkCalc"></div></div>
        <div class="field"><label for="tkSl">Stop loss (price, optional)</label><input id="tkSl" type="number" inputmode="decimal" step="any" placeholder="none">
          <div class="chips sm" data-for="tkSl">${[1, 2, 5].map(v => `<button data-p="${v}">${v}%</button>`).join('')}<button data-p="0">none</button></div></div>
        <div class="field"><label for="tkTp">Take profit (price, optional)</label><input id="tkTp" type="number" inputmode="decimal" step="any" placeholder="none">
          <div class="chips sm" data-for="tkTp">${[2, 5, 10].map(v => `<button data-p="${v}">${v}%</button>`).join('')}<button data-p="0">none</button></div></div>
        <div class="small" id="tkRisk"></div>
        <div class="small" id="tkErr" style="color:var(--down)"></div>
        <button class="btn primary big" id="tkGo"></button>
        <p class="small muted">Paper trade: filled instantly at the price shown, no fees. Stops are checked while the app is open, and when it reopens from the candles.</p>
      </div>`);
    const $b = s => body.querySelector(s);
    const num = el => { const v = parseFloat(el.value); return isFinite(v) && v > 0 ? v : null; };
    const calc = () => {
      const q = priceOf(sym), px = q && q.p;
      $b('#tkPx').textContent = px ? pxf(px) : 'No price';
      $b('#tkSrc').textContent = q ? (q.src === 'live' ? 'live' : q.src) + ' · ' + new Date(q.ms).toLocaleTimeString() : '';
      body.querySelectorAll('#tkSide button').forEach(b => b.classList.toggle('on', b.dataset.s === side));
      body.querySelectorAll('#tkMode button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      const v = num($b('#tkSize'));
      let qty = null, err = '';
      if (!px) err = 'No current price for ' + sym + '. Wait for the chart to load.';
      else if (!v) err = 'Enter a size.';
      else if (mode === 'shares') qty = Math.round(v * 10000) / 10000;
      else { qty = Math.floor(v / px); if (qty < 1) err = 'That amount buys less than one share.'; }
      $b('#tkCalc').textContent = px && qty ? (mode === 'shares' ? `≈ ${money(qty * px)}` : `= ${qty} shares ≈ ${money(qty * px)}`) : '';
      const sl = num($b('#tkSl')), tp = num($b('#tkTp')), long = side === 'long';
      if (!err && sl != null && (long ? sl >= px : sl <= px)) err = `Stop loss must be ${long ? 'below' : 'above'} the current price for a ${long ? 'buy' : 'short'}.`;
      if (!err && tp != null && (long ? tp <= px : tp >= px)) err = `Take profit must be ${long ? 'above' : 'below'} the current price for a ${long ? 'buy' : 'short'}.`;
      const risk = sl != null && qty ? Math.abs(px - sl) * qty : null, rew = tp != null && qty ? Math.abs(tp - px) * qty : null;
      $b('#tkRisk').innerHTML = [risk != null ? `Risk <b class="down">${money(risk)}</b>` : '', rew != null ? `Reward <b class="up">${money(rew)}</b>` : '', risk && rew ? `Reward/risk <b>${(rew / risk).toFixed(2)}</b>` : ''].filter(Boolean).join(' · ');
      $b('#tkErr').textContent = err;
      const go = $b('#tkGo');
      go.disabled = !!err;
      go.className = 'btn big ' + (long ? 'buyB' : 'sellB');
      go.textContent = qty && px ? `${long ? 'Buy' : 'Sell short'} ${qty} ${sym} at ${pxf(px)}` : (long ? 'Buy' : 'Sell short');
      return { px, qty, sl, tp, err };
    };
    $b('#tkSize').value = sz[mode];
    body.oninput = calc;
    body.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.s) { side = b.dataset.s; }
      if (b.dataset.m && b.dataset.m !== mode) { mode = b.dataset.m; $b('#tkSize').value = sz[mode]; }
      if (b.dataset.p != null && b.closest('[data-for]')) {
        const inp = $b('#' + b.closest('[data-for]').dataset.for), q = priceOf(sym), pc = +b.dataset.p;
        if (!pc || !q) inp.value = '';
        else {
          const isSl = inp.id === 'tkSl', down = (side === 'long') === isSl;
          inp.value = (q.p * (1 + (down ? -pc : pc) / 100)).toFixed(q.p < 1 ? 4 : 2);
        }
      }
      if (b.id === 'tkGo') {
        const o = calc(); if (o.err) return;
        sz[mode] = num($b('#tkSize')); store.set('tkSize', sz); store.set('tkMode', mode);
        const tr = { id: uid(), sym, side, qty: o.qty, entry: o.px, entryT: Date.now(), sl: o.sl, tp: o.tp, exit: null, exitT: null, reason: null, pl: null };
        trades.push(tr); chk[tr.id] = tr.entryT; saveChk(); save();
        closeSheet(); toast(`Paper ${side === 'long' ? 'buy' : 'short'}: ${tr.qty} ${sym} at ${pxf(tr.entry)}`);
        refresh(); return;
      }
      calc();
    };
    calc();
    const tick = setInterval(() => { if (my !== gen || $('#sheet').hidden || !body.querySelector('#tkPx')) return clearInterval(tick); calc(); }, 1000);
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
  $('#trFilt').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; render(); } };
  $('#trScreen').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'trStart') {
      const v = await ctx.askText('Starting balance', String(acct.start), 'Paper account starting balance ($)');
      const n = parseFloat(String(v || '').replace(/[$,\s]/g, ''));
      if (isFinite(n) && n > 0) { acct = { start: n }; store.set('acct', acct); syncSoon(); }
      render(); return;
    }
    if (b.id === 'trCsv') return csv();
    if (b.id === 'trReset') {
      if (await confirmBox('Delete all paper trades (open and closed) on all synced devices?', 'Delete all')) { trades = []; save(); refresh(); }
      return;
    }
    const id = b.dataset.ed || b.dataset.cl || b.dataset.del, tr = trades.find(t => t.id === id);
    if (b.dataset.go) return ctx.openChart(b.dataset.go);
    if (!tr) return;
    if (b.dataset.ed) edit(tr);
    if (b.dataset.cl) closeNow(tr);
    if (b.dataset.del && await confirmBox(`Delete this ${tr.sym} record from the ledger?`, 'Delete')) { trades = trades.filter(t => t !== tr); save(); refresh(); }
  });

  function csv() {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const iso = ms => ms ? new Date(ms).toISOString() : '';
    const rows = [['Symbol', 'Side', 'Qty', 'Entry', 'Invested', 'Entry time', 'Stop', 'Target', 'Exit', 'Exit time', 'Exit reason', 'P/L', 'P/L %', 'Status']];
    for (const t of [...trades].sort((a, b) => a.entryT - b.entryT)) {
      const p = t.exit == null ? priceOf(t.sym) : null;
      const pl = t.exit == null ? (p ? pnl(t, p.p) : '') : t.pl;
      rows.push([t.sym, t.side, t.qty, t.entry, (t.entry * t.qty).toFixed(2), iso(t.entryT), t.sl ?? '', t.tp ?? '', t.exit ?? (p ? p.p : ''), iso(t.exitT), REASON[t.reason] || '', pl === '' ? '' : pl.toFixed(2), pl === '' ? '' : (pl / (t.entry * t.qty) * 100).toFixed(2), t.exit == null ? 'open' : 'closed']);
    }
    const blob = new Blob([rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `paper-trades-${new Date().toLocaleDateString('en-CA')}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // live P/L on the screen
  setInterval(() => { if (!$('#trScreen').hidden && !document.hidden) render(); }, 2000);

  return {
    setPx, checkBars, render, drawChart, ticket, refresh,
    openSymbols: () => [...new Set(open().map(t => t.sym))],
    hasOpen: () => open().length > 0,
    // sync
    syncGet: () => ({ trades: Object.fromEntries(trades.map(t => [t.id, t])), acct }),
    syncSet: (map, a) => {
      trades = Object.values(map).filter(t => !t.del).map(({ t: _t, del, ...tr }) => tr).sort((x, y) => x.entryT - y.entryT);
      store.set('trades', trades);
      if (a) { acct = a; store.set('acct', acct); }
      refresh();
    },
  };
}
