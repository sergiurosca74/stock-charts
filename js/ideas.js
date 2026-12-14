// Ideas screen: results of the nightly scanner (GitHub Actions → "agent-data" branch).

const FILES = [
  { f: 'ideas.csv', label: 'Ideas (CSV)', note: 'One row per idea with the plan and every indicator value behind it' },
  { f: 'watchlist.csv', label: 'Waiting list (CSV)', note: 'Stocks close to a setup and the trigger each one waits for' },
  { f: 'prices.csv', label: 'Prices (CSV)', note: 'Last 60 daily candles of each idea' },
  { f: 'prompt.md', label: 'AI prompt (text)', note: 'Paste into Claude or another AI chat together with the CSV files' },
  { f: 'autopilot-trades.csv', label: 'Autopilot trades (CSV)', note: 'Every order and trade of the autopilot account' },
  { f: 'idea-outcomes.csv', label: 'Idea outcomes (CSV)', note: 'Every past idea followed as if traded, with its result in R' },
];

export function initIdeas(ctx) {
  const { $, esc, store, toast, openSheet, trading } = ctx;
  let data = store.get('agent.latest', null);
  let loadedAt = store.get('agent.loadedAt', 0);
  let extra = { auto: null, stats: null, at: 0, gen: null, err: '' }, apChart = null, statBy = 'bySetup';
  let charts = { gen: null, data: null, err: '', loading: false }, live = [], seen = null; // Charts tab
  let tab = 'ideas', side = 'all', setup = 'all', query = '', open = new Set(), loading = false, err = '';

  // where the scanner publishes: https://raw.githubusercontent.com/<owner>/<repo>/agent-data/
  function base() {
    const custom = store.get('agentUrl', '');
    if (custom) return custom.replace(/\/?$/, '/');
    const h = location.hostname, m = h.match(/^([^.]+)\.github\.io$/i);
    const repo = location.pathname.split('/').filter(Boolean)[0];
    if (m && repo) return `https://raw.githubusercontent.com/${m[1]}/${repo}/agent-data/`;
    return 'agent-data/';
  }
  function repoUrl() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/i), repo = location.pathname.split('/').filter(Boolean)[0];
    return m && repo ? `https://github.com/${m[1]}/${repo}` : null;
  }

  async function load(force) {
    if (loading) return;
    if (!force && data && Date.now() - loadedAt < 10 * 60e3) return;
    loading = true; render();
    try {
      const r = await fetch(base() + 'latest.json?t=' + Date.now(), { cache: 'no-store' });
      if (r.status === 404) throw new Error('none');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j.app !== 'candledesk-agent') throw new Error('Unexpected file');
      const fresh = !data || data.generated !== j.generated;
      data = j; loadedAt = Date.now(); err = '';
      store.set('agent.latest', data); store.set('agent.loadedAt', loadedAt);
      if (fresh && force) toast(`Scan of ${fmtDate(data.asOf)} loaded`);
    } catch (e) {
      err = e.message === 'none' ? 'none' : `Couldn't load the scan results (${e.message}).`;
    }
    loading = false; render();
  }

  const fmtDate = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  const px = v => v == null ? '—' : (+v).toFixed(2);
  const money = v => '$' + Math.round(v).toLocaleString('en-US');
  const regimeTxt = r => r === 'up' ? '<span class="up">market in an uptrend</span>' : r === 'down' ? '<span class="down">market in a downtrend</span>' : 'market mixed';
  const sideTag = s => `<span class="side ${s}">${s === 'long' ? 'Long' : 'Short'}</span>`;
  const orderTxt = i => `${i.side === 'long' ? 'Buy' : 'Short'} ${i.order}`;

  // shares for 1% risk of the paper account's equity, capped at 25% of equity
  function sizeFor(i) {
    const eq = trading.equity(), per = Math.abs(i.entry - i.stop);
    if (!(per > 0)) return 0;
    return Math.max(0, Math.min(Math.floor(eq * 0.01 / per), Math.floor(eq * 0.25 / i.entry)));
  }

  function filtered() {
    const list = (tab === 'watch' ? data.watch : data.ideas) || [];
    const q = query.trim().toUpperCase();
    return list.filter(x => (side === 'all' || x.side === side) && (setup === 'all' || x.setup === setup)
      && (!q || x.sym.includes(q) || (x.name || '').toUpperCase().includes(q) || (x.sector || '').toUpperCase().includes(q)));
  }

  function render() {
    const box = $('#idScreen');
    if (box.hidden) return;
    if (!data) {
      box.innerHTML = `<div class="empty">${loading ? 'Loading scan results…' : err === 'none' || !err
        ? `<p><b>No scan results yet.</b></p><p class="muted">The scanner runs every night on GitHub and posts up to 100 trade ideas before the market opens. It needs a one-time setup.</p><button class="btn primary" data-a="setup">How to set it up</button>`
        : `<p>${esc(err)}</p><button class="btn" data-a="refresh">Try again</button>`}</div>`;
      return;
    }
    const D = data, st = D.stats || {}, ch = D.changes || {};
    const age = (Date.now() - Date.parse(D.generated)) / 3600e3;
    const setups = Object.entries(D.setups || {});
    const list = filtered();
    const chg = [
      ch.triggered?.length ? `<b>Moved to ideas:</b> ${ch.triggered.map(x => esc(x.sym)).join(', ')}` : '',
      ch.expired?.length ? `<b>Expired from the waiting list:</b> ${ch.expired.map(x => esc(x.sym)).join(', ')}` : '',
      ch.dropped?.length ? `<b>No longer close to a setup:</b> ${ch.dropped.length} stock${ch.dropped.length > 1 ? 's' : ''}` : '',
    ].filter(Boolean);
    const A = D.autopilot;
    if (apChart) { apChart.remove(); apChart = null; }
    dropCharts();
    box.innerHTML = `
      <div class="idHead">
        <div class="idTitle"><b>Scan of ${fmtDate(D.asOf)} close</b>${D.mock ? ' <span class="pendTag">TEST DATA</span>' : ''}
          <div class="small muted">Made ${new Date(D.generated).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · ${regimeTxt(D.market?.regime)} (SPY ${px(D.market?.spy?.close)}) · ${st.scanned ?? '?'} stocks scanned${age > 30 ? ' · <span class="down">older than a day: check the nightly scan</span>' : ''}</div></div>
        <div class="btnRow"><button class="btn sm" data-a="refresh">${loading ? 'Loading…' : 'Refresh'}</button><button class="btn sm" data-a="files">Download files</button><button class="btn sm ghost" data-a="setup">Setup</button></div>
      </div>
      ${D.problems?.length ? `<div class="idNote warn small">${D.problems.map(esc).join('<br>')}</div>` : ''}
      ${D.feed === 'iex' ? '<div class="idNote warn small">Volumes come from IEX only (a small part of the market), so volume rules are less reliable.</div>' : ''}
      <div class="seg idTabs" id="idTab"><button data-t="ideas">Ideas <small>${D.ideas.length}</small></button><button data-t="charts">Charts</button><button data-t="watch">Waiting <small>${D.watch.length}</small></button><button data-t="auto">Autopilot${A ? ` <small class="${A.returnPct >= 0 ? 'up' : 'down'}">${A.returnPct >= 0 ? '+' : ''}${A.returnPct}%</small>` : ''}</button><button data-t="stats">Stats</button></div>
      ${tab === 'ideas' || tab === 'watch' || tab === 'charts' ? `
      ${chg.length ? `<div class="idNote small">${chg.join(' · ')}</div>` : ''}
      <div class="idBar">
        <div class="seg" id="idSide"><button data-sd="all">All</button><button data-sd="long">Long</button><button data-sd="short">Short</button></div>
        <select id="idSetup" aria-label="Setup"><option value="all">All setups</option>${setups.map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('')}</select>
        <input id="idQ" type="search" placeholder="Symbol, name or sector" value="${esc(query)}" autocomplete="off">
      </div>
      ${tab === 'charts' ? chartsHtml(list) : `<div id="idRows" class="icards">${list.length ? list.map(tab === 'ideas' ? ideaCard : watchCard).join('') : '<div class="empty">Nothing matches these filters.</div>'}</div>`}
      <p class="small muted">Ideas come from simple rules on daily candles, not advice. Sizes risk 1% of your paper equity (${money(trading.equity())}), at most 25% of equity per position. Orders from ideas expire after 3 trading days.</p>`
      : tab === 'auto' ? autoHtml() : statsHtml()}`;
    box.querySelectorAll('#idTab button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    if (tab === 'ideas' || tab === 'watch' || tab === 'charts') {
      box.querySelectorAll('#idSide button').forEach(b => b.classList.toggle('on', b.dataset.sd === side));
      box.querySelector('#idSetup').value = setup;
      if (tab === 'charts') { loadCharts(); watchCharts(box); }
    } else {
      loadExtra();
      if (tab === 'auto') drawEquity();
      box.querySelectorAll('#stBy button').forEach(b => b.classList.toggle('on', b.dataset.by === statBy));
    }
  }

  // ---- autopilot account and statistics (autopilot.json, stats.json) ----
  async function loadExtra(force) {
    if (extra.loading || (!force && extra.gen === data.generated && extra.auto)) return;
    extra.loading = true;
    try {
      const get = async f => { const r = await fetch(base() + f + '?t=' + Date.now(), { cache: 'no-store' }); if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
      const [a, st] = await Promise.all([get('autopilot.json'), get('stats.json')]);
      extra = { auto: a, stats: st, gen: data.generated, err: a ? '' : 'none' };
    } catch (e) { extra.err = e.message; }
    extra.loading = false;
    if (tab === 'auto' || tab === 'stats') render();
  }
  const pct = v => v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  const rr = v => v == null ? '—' : `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${v.toFixed(2)}R</span>`;
  const usd = v => v == null ? '—' : `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v < 0 ? '-' : '+'}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>`;
  const waitMsg = () => extra.err && extra.err !== 'none' ? `<div class="empty">Couldn't load (${esc(extra.err)}). <button class="btn sm" data-a="refresh">Try again</button></div>`
    : extra.err === 'none' ? '<div class="empty">No autopilot data yet. It starts with the next nightly scan.</div>' : '<div class="empty">Loading…</div>';

  function autoHtml() {
    const a = extra.auto;
    if (!a || extra.gen !== data.generated) return waitMsg();
    const S = a.summary, T = a.trades;
    const open = T.filter(t => t.status === 'open'), pend = T.filter(t => t.status === 'pending');
    const closed = T.filter(t => t.status === 'closed' || t.status === 'expired').sort((x, y) => (y.exitDate || '').localeCompare(x.exitDate || '')).slice(0, 60);
    const you = trading.account();
    const youRet = (you.equity / you.start - 1) * 100;
    const ur = t => (t.side === 'long' ? t.last - t.fill : t.fill - t.last);
    const sym = t => `<button class="linkb" data-go="${esc(t.sym)}">${esc(t.sym)}</button>`;
    return `
      <div class="trSum">
        <div><span>Autopilot equity</span><b class="num">$${S.equity.toLocaleString('en-US', { maximumFractionDigits: 0 })}</b><small class="${S.returnPct >= 0 ? 'up' : 'down'}">${pct(S.returnPct)} since ${fmtDate(a.equity[0]?.d)}</small></div>
        <div><span>Your paper account</span><b class="num">$${Math.round(you.equity).toLocaleString('en-US')}</b><small class="${youRet >= 0 ? 'up' : 'down'}">${pct(youRet)} all time</small></div>
        <div><span>Win rate</span><b class="num">${S.winRate ?? '—'}${S.winRate != null ? '%' : ''}</b><small>${S.closed} closed</small></div>
        <div><span>Average result</span><b class="num">${rr(S.avgR)}</b><small>profit factor ${S.profitFactor ?? '—'}</small></div>
        <div><span>Max drawdown</span><b class="num">${S.maxDrawdownPct.toFixed(1)}%</b><small>${S.open} open · ${S.pending} pending</small></div>
      </div>
      <div id="apChart" class="apChart"></div>
      <h3 class="idH">Open positions (${open.length})</h3>
      ${open.length ? `<div class="scroll"><table class="tr"><thead><tr><th>Symbol</th><th>Side</th><th>Setup</th><th class="r">Shares</th><th class="r">Entry</th><th>Filled</th><th class="r">Stop</th><th class="r">Target</th><th class="r">Last close</th><th class="r">P/L</th><th class="r">Now</th><th class="r">Days</th></tr></thead><tbody>
        ${open.map(t => `<tr><td>${sym(t)}</td><td>${sideTag(t.side)}</td><td class="nw">${esc(t.setupName)} <small class="muted">${t.score}</small></td><td class="r num">${t.qty}</td><td class="r num">${px(t.fill)}</td><td class="nw">${fmtDate(t.fillDate)}</td><td class="r num">${px(t.stop)}</td><td class="r num">${px(t.target)}</td><td class="r num">${px(t.last)}</td><td class="r num nw">${usd(ur(t) * t.qty)}</td><td class="r num">${rr(ur(t) / t.risk)}</td><td class="r num">${t.held}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="small muted">None.</p>'}
      <h3 class="idH">Orders for the next session (${pend.length})</h3>
      ${pend.length ? `<div class="scroll"><table class="tr"><thead><tr><th>Symbol</th><th>Side</th><th>Setup</th><th class="r">Shares</th><th>Order</th><th class="r">Stop</th><th class="r">Target</th><th>Placed</th><th class="r">Sessions left</th></tr></thead><tbody>
        ${pend.map(t => `<tr><td>${sym(t)}</td><td>${sideTag(t.side)}</td><td class="nw">${esc(t.setupName)} <small class="muted">${t.score}</small></td><td class="r num">${t.qty}</td><td class="nw">${t.order} <b class="num">${px(t.entry)}</b></td><td class="r num">${px(t.stop)}</td><td class="r num">${px(t.target)}</td><td class="nw">${fmtDate(t.placed)}</td><td class="r num">${a.rules.orderDays - (t.sessions || 0)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="small muted">None.</p>'}
      <h3 class="idH">Closed and expired (latest ${closed.length})</h3>
      ${closed.length ? `<div class="scroll"><table class="tr"><thead><tr><th>Symbol</th><th>Side</th><th>Setup</th><th class="r">Shares</th><th class="r">Entry</th><th class="r">Exit</th><th>Dates</th><th>Reason</th><th class="r">Days</th><th class="r">Result</th><th class="r">P/L</th></tr></thead><tbody>
        ${closed.map(t => t.status === 'expired'
          ? `<tr class="void"><td>${sym(t)}</td><td>${sideTag(t.side)}</td><td class="nw">${esc(t.setupName)}</td><td class="r num">${t.qty}</td><td class="r num">${t.order} ${px(t.entry)}</td><td></td><td class="nw">${fmtDate(t.placed)}</td><td class="muted">not filled</td><td></td><td></td><td></td></tr>`
          : `<tr><td>${sym(t)}</td><td>${sideTag(t.side)}</td><td class="nw">${esc(t.setupName)}</td><td class="r num">${t.qty}</td><td class="r num">${px(t.fill)}</td><td class="r num">${px(t.exit)}</td><td class="nw">${fmtDate(t.fillDate)} → ${fmtDate(t.exitDate)}</td><td class="nw">${esc(t.reason)}</td><td class="r num">${t.held}</td><td class="r num">${rr(t.r)}</td><td class="r num nw">${usd(t.pl)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="small muted">None yet.</p>'}
      <p class="small muted">The autopilot trades its own $${a.start.toLocaleString('en-US')} paper account on GitHub every night, from the top ideas: score ${a.rules.minScore}+, ${a.rules.riskPct}% risk per trade, at most ${a.rules.maxOpen} positions and orders, ${a.rules.maxPerSector} per sector, positions together at most ${a.rules.maxGrossPct}% of equity, exit after ${a.rules.timeStopDays} sessions at the latest. It works on daily candles: orders fill at the next sessions' prices; when a day touches both the stop and the target, the stop counts. Values are as of the last close.</p>`;
  }

  function drawEquity() {
    const el = document.querySelector('#apChart'), a = extra.auto;
    if (!el || !a || !window.LightweightCharts || a.equity.length < 1) return;
    const LC = window.LightweightCharts, css = getComputedStyle(document.documentElement);
    const v = n => css.getPropertyValue(n).trim();
    apChart = LC.createChart(el, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: v('--muted') || '#888', attributionLogo: false }, grid: { vertLines: { visible: false }, horzLines: { color: v('--line') || '#333' } }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false }, handleScroll: false, handleScale: false });
    const up = a.summary.equity >= a.start;
    const s = apChart.addSeries(LC.AreaSeries, { lineColor: up ? '#16a34a' : '#dc2626', topColor: up ? 'rgba(22,163,74,.25)' : 'rgba(220,38,38,.25)', bottomColor: 'rgba(0,0,0,0)', lineWidth: 2, priceFormat: { type: 'price', precision: 0, minMove: 1 } });
    s.setData(a.equity.map(e => ({ time: e.d, value: e.eq })));
    s.createPriceLine({ price: a.start, color: v('--muted') || '#888', lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: false, title: 'start' });
    apChart.timeScale().fitContent();
  }

  function statTable(rows, money) {
    if (!rows?.length) return '<p class="small muted">No data yet.</p>';
    return `<div class="scroll"><table class="tr st"><thead><tr><th></th><th class="r">Ideas</th><th class="r">Filled</th><th class="r">Closed</th><th class="r">Win rate</th><th class="r">Avg result</th><th class="r">Total</th><th class="r">Avg win</th><th class="r">Avg loss</th><th class="r">Profit factor</th><th class="r">Avg days</th>${money ? '<th class="r">P/L</th>' : ''}</tr></thead><tbody>
      ${rows.map(r => `<tr><td class="nw"><b>${esc(r.key)}</b></td><td class="r num">${r.placed}</td><td class="r num">${r.fillRate != null ? r.fillRate + '%' : '—'}</td><td class="r num">${r.closed}${r.closed && r.closed < 30 ? ' <small class="muted" title="Small sample">•</small>' : ''}</td><td class="r num">${r.winRate != null ? r.winRate + '%' : '—'}</td><td class="r num">${rr(r.avgR)}</td><td class="r num">${rr(r.totalR)}</td><td class="r num">${rr(r.avgWinR)}</td><td class="r num">${rr(r.avgLossR)}</td><td class="r num">${r.profitFactor ?? '—'}</td><td class="r num">${r.avgDays ?? '—'}</td>${money ? `<td class="r num nw">${usd(r.pl)}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>`;
  }

  function statsHtml() {
    const st = extra.stats;
    if (!st || extra.gen !== data.generated) return waitMsg();
    const mine = trading.ideaStats();
    const BY = [['bySetup', 'Setup'], ['bySide', 'Long / short'], ['byCap', 'Size'], ['byScore', 'Score'], ['byRegime', 'Market']];
    return `
      <p class="small">Every idea since <b>${fmtDate(st.since)}</b> is followed as if it had been traded: the same orders, stops, targets and 20-session limit, with no money limits. <b>R</b> is the result in multiples of the risk: +2R is a full target, −1R a full stop. A setup is worth keeping when its average result stays above 0R over many trades.</p>
      <div class="trSum">
        <div><span>Ideas followed</span><b class="num">${st.all.placed}</b><small>${st.all.open} open now</small></div>
        <div><span>Closed</span><b class="num">${st.all.closed}</b><small>${st.all.fillRate != null ? st.all.fillRate + '% of orders filled' : ''}</small></div>
        <div><span>Win rate</span><b class="num">${st.all.winRate ?? '—'}${st.all.winRate != null ? '%' : ''}</b></div>
        <div><span>Average result</span><b class="num">${rr(st.all.avgR)}</b><small>total ${st.all.totalR}R</small></div>
      </div>
      <h3 class="idH">All ideas, followed as if traded</h3>
      <div class="seg" id="stBy">${BY.map(([k, l]) => `<button data-by="${k}">${l}</button>`).join('')}</div>
      ${statTable(st[statBy])}
      <h3 class="idH">Autopilot account, by setup</h3>
      ${statTable(st.autopilot?.bySetup, true)}
      <h3 class="idH">Your paper trades from ideas, by setup</h3>
      ${mine.length ? statTable(mine, true) : '<p class="small muted">None closed yet. Trades you open from the Ideas screen are counted here.</p>'}
      <p class="small muted">• = fewer than 30 closed trades: too few to judge, results can swing a lot. Results on daily candles; when a day touches both the stop and the target, the stop counts.</p>`;
  }

  function ideaCard(i) {
    const k = 'i:' + i.sym, isOpen = open.has(k), m = i.m || {}, n = sizeFor(i);
    return `<div class="icard ${isOpen ? 'on' : ''}" data-k="${esc(k)}">
      <div class="l1" data-a="toggle"><b class="isym">${esc(i.sym)}</b>${sideTag(i.side)}<span class="setup">${esc(i.setupName)}</span><span class="score" title="Scanner score 0-100">${i.score}</span></div>
      <div class="small muted ell" data-a="toggle">${esc(i.name)}${i.sector ? ' · ' + esc(i.sector) : ''}${i.fromWatch ? ' · <span class="up">from the waiting list</span>' : ''}</div>
      <div class="lv" data-a="toggle"><span>${orderTxt(i)} <b class="num">${px(i.entry)}</b></span><span>Stop <b class="num down">${px(i.stop)}</b></span><span>Target <b class="num up">${px(i.target)}</b></span><span class="muted">${n} sh ≈ ${money(n * i.entry)}</span></div>
      ${i.warnings?.length ? `<div class="warns">${i.warnings.map(w => `<span>${esc(w)}</span>`).join('')}</div>` : ''}
      ${isOpen ? `<div class="more">
        <ul class="small">${(i.reasons || []).map(r => `<li>${esc(r)}</li>`).join('')}</ul>
        <div class="kv small">
          <span>Close <b class="num">${px(m.close)}</b> <span class="${m.chgPct >= 0 ? 'up' : 'down'}">${m.chgPct >= 0 ? '+' : ''}${px(m.chgPct)}%</span></span>
          <span>RSI <b class="num">${px(m.rsi)}</b></span><span>ATR <b class="num">${px(m.atr)}</b> (${px(m.atrPct)}%)</span>
          <span>Volume <b class="num">${px(m.relVol)}×</b> avg</span><span>Traded/day <b class="num">${money((m.dollarVol20 || 0) / 1e6)}M</b></span>
          <span>3 months <b class="num">${px(m.ret3m)}%</b> (vs SPY ${m.rs3m >= 0 ? '+' : ''}${px(m.rs3m)}%)</span>
          <span>52w range <b class="num">${px(m.lo52)}–${px(m.hi52)}</b></span>
          <span>Earnings <b>${i.earnings ? fmtDate(i.earnings) : '—'}</b></span><span>Index <b>${esc(i.index)}</b></span>
        </div>
        <div class="btnRow">
          <button class="btn sm" data-a="chart">Chart with levels</button>
          <button class="btn sm ${i.side === 'long' ? 'buyB' : 'sellB'}" data-a="order">Place ${i.order} order at ${px(i.entry)}</button>
          <button class="btn sm" data-a="now">${i.side === 'long' ? 'Buy' : 'Short'} now</button>
        </div></div>` : ''}
    </div>`;
  }

  // ---- Charts tab: a still chart of every idea, the reasoning below it (charts.json from the scanner) ----
  const MA = [['e20', 'EMA 20', '#3b82f6', 1.5], ['s50', 'SMA 50', '#f59e0b', 1.5], ['s200', 'SMA 200', '#a855f7', 3]];
  async function loadCharts(force) {
    if (charts.loading || (!force && charts.gen === data.generated && (charts.data || charts.err))) return;
    charts.loading = true;
    try {
      const r = await fetch(base() + 'charts.json?t=' + Date.now(), { cache: 'no-store' });
      if (r.status === 404) throw new Error('none');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      charts = { gen: data.generated, data: j.asOf === data.asOf ? j.charts : null, err: j.asOf === data.asOf ? '' : 'none' };
    } catch (e) { charts = { gen: data.generated, data: null, err: e.message }; }
    charts.loading = false;
    if (tab === 'charts') render();
  }
  function chartsHtml(list) {
    if (!charts.data) return charts.err === 'none' ? '<div class="empty">Charts come with the next scan: the scanner starts saving them tonight.</div>'
      : charts.err ? `<div class="empty">Couldn't load the charts (${esc(charts.err)}). <button class="btn sm" data-a="refresh">Try again</button></div>` : '<div class="empty">Loading charts…</div>';
    const legend = `<div class="chLegend small">${MA.map(([, n, c, w]) => `<span><i style="background:${c};height:${w + 1}px"></i>${n}</span>`).join('')}<span><i class="dash" style="border-color:var(--accent)"></i>Entry</span><span><i class="dash" style="border-color:var(--down)"></i>Stop</span><span><i class="dash" style="border-color:var(--up)"></i>Target</span></div>`;
    return `${legend}<div class="chList">${list.length ? list.map(chartCard).join('') : '<div class="empty">Nothing matches these filters.</div>'}</div>
      <p class="small muted">Daily candles of the last ~6 months. The averages are worked out on the full daily history.</p>`;
  }
  function chartCard(i) {
    const m = i.m || {}, n = sizeFor(i), risk = Math.abs(i.entry - i.stop), rwd = Math.abs(i.target - i.entry);
    return `<div class="icard chcard" data-k="${esc('i:' + i.sym)}">
      <div class="l1"><button class="linkb isym" data-go="${esc(i.sym)}">${esc(i.sym)}</button>${sideTag(i.side)}<span class="setup">${esc(i.setupName)}</span><span class="score" title="Scanner score 0-100">${i.score}</span></div>
      <div class="small muted ell">${esc(i.name)}${i.sector ? ' · ' + esc(i.sector) : ''} · close <b class="num">${px(m.close)}</b> <span class="${m.chgPct >= 0 ? 'up' : 'down'}">${m.chgPct >= 0 ? '+' : ''}${px(m.chgPct)}%</span></div>
      ${charts.data[i.sym] ? `<div class="ichart" data-sym="${esc(i.sym)}"></div>` : '<div class="empty small">No chart data for this symbol.</div>'}
      <div class="lv"><span>${orderTxt(i)} <b class="num">${px(i.entry)}</b></span><span>Stop <b class="num down">${px(i.stop)}</b></span><span>Target <b class="num up">${px(i.target)}</b></span><span>R/R <b class="num">${risk > 0 ? (rwd / risk).toFixed(1) : '—'}</b></span><span class="muted">${n} sh ≈ ${money(n * i.entry)}</span></div>
      ${i.warnings?.length ? `<div class="warns">${i.warnings.map(w => `<span>${esc(w)}</span>`).join('')}</div>` : ''}
      <ul class="small why">${(i.reasons || []).map(r => `<li>${esc(r)}</li>`).join('')}</ul>
      <div class="kv small"><span>RSI <b class="num">${px(m.rsi)}</b></span><span>ATR <b class="num">${px(m.atrPct)}%</b></span><span>Volume <b class="num">${px(m.relVol)}×</b> avg</span><span>3 months <b class="num">${px(m.ret3m)}%</b> (vs SPY ${m.rs3m >= 0 ? '+' : ''}${px(m.rs3m)}%)</span><span>Earnings <b>${i.earnings ? fmtDate(i.earnings) : '—'}</b></span></div>
      <div class="btnRow">
        <button class="btn sm" data-a="chart">Open in chart</button>
        <button class="btn sm ${i.side === 'long' ? 'buyB' : 'sellB'}" data-a="order">Place ${i.order} order at ${px(i.entry)}</button>
        <button class="btn sm" data-a="now">${i.side === 'long' ? 'Buy' : 'Short'} now</button>
      </div>
    </div>`;
  }
  // draw a chart only when its card scrolls near the screen; free the ones far away
  function watchCharts(box) {
    if (!charts.data || !window.LightweightCharts) return;
    seen = new IntersectionObserver(es => {
      for (const e of es) {
        const el = e.target, has = live.find(x => x.el === el);
        if (e.isIntersecting && !has) { const c = drawIdeaChart(el); if (c) live.push({ el, c }); }
        else if (!e.isIntersecting && has) { has.c.remove(); live = live.filter(x => x !== has); }
      }
    }, { rootMargin: '600px 0px' });
    box.querySelectorAll('.ichart').forEach(el => seen.observe(el));
  }
  function dropCharts() {
    if (seen) { seen.disconnect(); seen = null; }
    for (const x of live) x.c.remove();
    live = [];
  }
  function drawIdeaChart(el) {
    const sym = el.dataset.sym, d = charts.data[sym], i = data.ideas.find(x => x.sym === sym);
    if (!d || !i) return null;
    const LC = window.LightweightCharts, css = getComputedStyle(document.documentElement), v = k => css.getPropertyValue(k).trim();
    const c = LC.createChart(el, {
      autoSize: true, handleScroll: false, handleScale: false,
      layout: { background: { color: 'transparent' }, textColor: v('--muted') || '#888', attributionLogo: false, fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: v('--line') || '#333' } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.2 } },
      timeScale: { borderVisible: false, rightOffset: 2, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: LC.CrosshairMode.Magnet },
    });
    const t = d.d;
    const vol = c.addSeries(LC.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    vol.setData(t.map((time, k) => ({ time, value: d.v[k], color: d.c[k] >= d.o[k] ? 'rgba(22,163,74,.35)' : 'rgba(220,38,38,.35)' })));
    const cs = c.addSeries(LC.CandlestickSeries, { upColor: '#16a34a', downColor: '#dc2626', borderVisible: false, wickUpColor: '#16a34a', wickDownColor: '#dc2626', priceLineVisible: false, lastValueVisible: false });
    cs.setData(t.map((time, k) => ({ time, open: d.o[k], high: d.h[k], low: d.l[k], close: d.c[k] })));
    for (const [key, , color, w] of MA) {
      const s = c.addSeries(LC.LineSeries, { color, lineWidth: w, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(t.map((time, k) => d[key][k] == null ? { time } : { time, value: d[key][k] }));
    }
    const line = (price, color, title) => cs.createPriceLine({ price, color, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title });
    line(i.entry, v('--accent') || '#4c8dff', i.order); line(i.stop, '#dc2626', 'stop'); line(i.target, '#16a34a', 'target');
    c.timeScale().fitContent();
    return c;
  }

  function watchCard(w) {
    const m = w.m || {};
    return `<div class="icard watch" data-k="${esc('w:' + w.sym)}">
      <div class="l1"><b class="isym">${esc(w.sym)}</b>${sideTag(w.side)}<span class="setup">${esc(w.setupName)}</span><span class="score">${w.score}</span></div>
      <div class="small muted ell">${esc(w.name)}${w.sector ? ' · ' + esc(w.sector) : ''}</div>
      <div class="small"><b>Waiting for:</b> ${esc(w.trigger)}</div>
      <div class="lv small"><span>Now <b class="num">${px(m.close)}</b></span><span>Level <b class="num">${px(w.level)}</b> (${w.distPct >= 0 ? '+' : ''}${px(w.distPct)}%)</span><span class="muted">${w.days ? `${w.days} trading day${w.days > 1 ? 's' : ''} on list` : 'new today'} · since ${fmtDate(w.added)}</span></div>
      ${w.warnings?.length ? `<div class="warns">${w.warnings.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
      <div class="btnRow"><button class="btn sm" data-a="wchart">Chart</button></div>
    </div>`;
  }

  function ideaFrom(i) { return { setup: i.setup, setupName: i.setupName, score: i.score, asOf: data.asOf }; }

  function files() {
    const body = openSheet('Download scan files', `
      <p class="small muted">Scan of ${fmtDate(data?.asOf)}. For a manual review: download the files and attach them to a chat with Claude (or another AI), then paste the prompt.</p>
      <div class="files">${FILES.map(x => `<button class="btn" data-f="${x.f}"><b>${x.label}</b><small>${x.note}</small></button>`).join('')}</div>
      <div class="btnRow"><button class="btn primary" data-f="all">Download the first four</button></div>`);
    body.onclick = async e => {
      const b = e.target.closest('[data-f]'); if (!b) return;
      const list = b.dataset.f === 'all' ? FILES.slice(0, 4).map(x => x.f) : [b.dataset.f];
      for (const f of list) {
        try {
          const r = await fetch(base() + f + '?t=' + Date.now(), { cache: 'no-store' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const blob = new Blob([await r.text()], { type: f.endsWith('.csv') ? 'text/csv' : 'text/markdown' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = f.replace(/(\.\w+)$/, `-${data?.asOf || 'scan'}$1`);
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
          await new Promise(r => setTimeout(r, 400));
        } catch (er) { toast(`Couldn't download ${f}: ${er.message}`); }
      }
    };
  }

  function setupGuide() {
    const repo = repoUrl();
    openSheet('Nightly scan: one-time setup', `
      <p class="small">The scanner runs on GitHub's servers every night after the US close (about 2–3 AM New York time) and posts the results as soon as it finishes, hours before the open. Your devices can be off.</p>
      <ol class="small steps">
        <li><b>Alpaca paper account</b> (free, no deposit): sign up at <a href="https://app.alpaca.markets/signup" target="_blank" rel="noopener">alpaca.markets</a>. You only need the paper trading account.</li>
        <li>In the Alpaca dashboard, make sure <b>Paper</b> is selected, find <b>API Keys</b> and click <b>Generate New Keys</b>. Copy the <b>Key</b> and the <b>Secret</b> (the secret is shown only once).</li>
        <li>Open ${repo ? `<a href="${repo}/settings/secrets/actions" target="_blank" rel="noopener">your repository's secrets page</a>` : 'your GitHub repository → Settings → Secrets and variables → Actions'} and add three <b>repository secrets</b> (New repository secret):
          <ul><li><code>ALPACA_KEY</code>: the Alpaca key</li><li><code>ALPACA_SECRET</code>: the Alpaca secret</li><li><code>FINNHUB_KEY</code>: your Finnhub key (the same one as in Settings), used for earnings dates</li></ul></li>
        <li>Open ${repo ? `<a href="${repo}/actions/workflows/scan.yml" target="_blank" rel="noopener">the Nightly scan page</a>` : 'the Actions tab → Nightly scan'}, click <b>Run workflow</b> to run the first scan now. It takes a few minutes.</li>
        <li>Come back here and tap <b>Refresh</b>.</li>
      </ol>
      <p class="small muted">Results are saved in the <code>agent-data</code> branch of your repository (public, like the site). Keys stay in GitHub's encrypted secrets.</p>
      <p class="small muted">Reading from: <code>${esc(base())}</code></p>`);
  }

  $('#idScreen').addEventListener('click', e => {
    const b = e.target.closest('button, [data-a]'); if (!b) return;
    if (b.dataset.t) { tab = b.dataset.t; open.clear(); return render(); }
    if (b.dataset.by) { statBy = b.dataset.by; return render(); }
    if (b.dataset.go) return ctx.openChart(b.dataset.go);
    if (b.dataset.sd) { side = b.dataset.sd; return render(); }
    const a = b.dataset.a; if (!a) return;
    if (a === 'refresh') { if (tab === 'auto' || tab === 'stats') loadExtra(true); if (tab === 'charts') loadCharts(true); return load(true); }
    if (a === 'files') return files();
    if (a === 'setup') return setupGuide();
    const card = b.closest('[data-k]'); if (!card) return;
    const k = card.dataset.k, sym = k.slice(2);
    if (a === 'toggle') { open.has(k) ? open.delete(k) : open.add(k); return render(); }
    if (a === 'wchart') { trading.setIdea(null); return ctx.openChart(sym); }
    const i = data.ideas.find(x => x.sym === sym); if (!i) return;
    const lv = { sym, side: i.side, entry: i.entry, stop: i.stop, target: i.target, order: i.order };
    trading.setIdea(lv);
    if (a === 'chart') return ctx.openChart(sym);
    const pre = { sym, sl: i.stop, tp: i.target, qty: sizeFor(i) || undefined, idea: ideaFrom(i) };
    if (a === 'order') trading.ticket(i.side, { ...pre, kind: i.order, px: i.entry });
    if (a === 'now') { ctx.openChart(sym); trading.ticket(i.side, { ...pre, kind: 'market' }); }
  });
  $('#idScreen').addEventListener('change', e => { if (e.target.id === 'idSetup') { setup = e.target.value; render(); } });
  $('#idScreen').addEventListener('input', e => {
    if (e.target.id !== 'idQ') return;
    query = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const q = $('#idQ'); if (q) { q.focus(); q.setSelectionRange(pos, pos); }
  });

  return { render, load, show: () => { render(); load(false); } };
}
