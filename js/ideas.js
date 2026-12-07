// Ideas screen: results of the nightly scanner (GitHub Actions → "agent-data" branch).

const FILES = [
  { f: 'ideas.csv', label: 'Ideas (CSV)', note: 'One row per idea with the plan and every indicator value behind it' },
  { f: 'watchlist.csv', label: 'Waiting list (CSV)', note: 'Stocks close to a setup and the trigger each one waits for' },
  { f: 'prices.csv', label: 'Prices (CSV)', note: 'Last 60 daily candles of each idea' },
  { f: 'prompt.md', label: 'AI prompt (text)', note: 'Paste into Claude or another AI chat together with the CSV files' },
];

export function initIdeas(ctx) {
  const { $, esc, store, toast, openSheet, trading } = ctx;
  let data = store.get('agent.latest', null);
  let loadedAt = store.get('agent.loadedAt', 0);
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
    const list = (tab === 'ideas' ? data.ideas : data.watch) || [];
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
    box.innerHTML = `
      <div class="idHead">
        <div class="idTitle"><b>Scan of ${fmtDate(D.asOf)} close</b>${D.mock ? ' <span class="pendTag">TEST DATA</span>' : ''}
          <div class="small muted">Made ${new Date(D.generated).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · ${regimeTxt(D.market?.regime)} (SPY ${px(D.market?.spy?.close)}) · ${st.scanned ?? '?'} stocks scanned${age > 30 ? ' · <span class="down">older than a day: check the nightly scan</span>' : ''}</div></div>
        <div class="btnRow"><button class="btn sm" data-a="refresh">${loading ? 'Loading…' : 'Refresh'}</button><button class="btn sm" data-a="files">Download files</button><button class="btn sm ghost" data-a="setup">Setup</button></div>
      </div>
      ${D.problems?.length ? `<div class="idNote warn small">${D.problems.map(esc).join('<br>')}</div>` : ''}
      ${D.feed === 'iex' ? '<div class="idNote warn small">Volumes come from IEX only (a small part of the market), so volume rules are less reliable.</div>' : ''}
      ${chg.length ? `<div class="idNote small">${chg.join(' · ')}</div>` : ''}
      <div class="idBar">
        <div class="seg" id="idTab"><button data-t="ideas">Ideas (${D.ideas.length})</button><button data-t="watch">Waiting list (${D.watch.length})</button></div>
        <div class="seg" id="idSide"><button data-sd="all">All</button><button data-sd="long">Long</button><button data-sd="short">Short</button></div>
        <select id="idSetup" aria-label="Setup"><option value="all">All setups</option>${setups.map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('')}</select>
        <input id="idQ" type="search" placeholder="Symbol, name or sector" value="${esc(query)}" autocomplete="off">
      </div>
      <div id="idRows" class="icards">${list.length ? list.map(tab === 'ideas' ? ideaCard : watchCard).join('') : '<div class="empty">Nothing matches these filters.</div>'}</div>
      <p class="small muted">Ideas come from simple rules on daily candles, not advice. Sizes risk 1% of your paper equity (${money(trading.equity())}), at most 25% of equity per position. Orders from ideas expire after 3 trading days.</p>`;
    box.querySelectorAll('#idTab button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    box.querySelectorAll('#idSide button').forEach(b => b.classList.toggle('on', b.dataset.sd === side));
    box.querySelector('#idSetup').value = setup;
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
      <div class="btnRow"><button class="btn primary" data-f="all">Download all four</button></div>`);
    body.onclick = async e => {
      const b = e.target.closest('[data-f]'); if (!b) return;
      const list = b.dataset.f === 'all' ? FILES.map(x => x.f) : [b.dataset.f];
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
    if (b.dataset.sd) { side = b.dataset.sd; return render(); }
    const a = b.dataset.a; if (!a) return;
    if (a === 'refresh') return load(true);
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
