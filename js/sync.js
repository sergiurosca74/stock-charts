// Sync between devices through a secret GitHub Gist.
// Every watchlist, drawing and setting group carries a "last changed" time (t);
// when two devices disagree, the newer one wins item by item. Deletions are kept
// as tombstones so a deleted item does not come back from the other device.

const API = 'https://api.github.com';
export const SYNC_FILE = 'candledesk-sync.json';
const TOMB_DAYS = 60;

// JSON with sorted keys, so equal content always compares equal.
export function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
const strip = ({ t, del, ...c }) => c;

// local: { lists: {id: {name, items}}, listOrder: [...], inds: [...], recent: [...], drawings: {id: {sym, d}} }
// shadow: the merged document from the last sync (null on the first sync of this device)
export function stamp(local, shadow, now) {
  const first = !shadow;
  // fresh: a group this device has never synced before counts as old, so it never overrides other devices
  const map = (cur, old, fresh = first || !old) => {
    old = old || {};
    const out = {};
    for (const [id, c] of Object.entries(cur)) {
      const o = old[id];
      const same = o && !o.del && stable(strip(o)) === stable(c);
      out[id] = { ...c, t: fresh ? 0 : same ? o.t : now };
    }
    for (const [id, o] of Object.entries(old)) if (!(id in cur)) out[id] = o.del ? o : { t: now, del: true };
    return out;
  };
  const one = (v, o) => ({ v, t: first ? 0 : o && stable(o.v) === stable(v) ? o.t : now });
  return {
    lists: map(local.lists, shadow?.lists),
    listOrder: one(local.listOrder, shadow?.listOrder),
    inds: one(local.inds, shadow?.inds),
    recent: one(local.recent, shadow?.recent),
    drawings: map(local.drawings, shadow?.drawings),
    trades: map(local.trades || {}, shadow?.trades),
    acct: one(local.acct, shadow?.acct),
    strats: map(local.strats || {}, shadow?.strats),
    wlItems: map(local.wlItems || {}, shadow?.wlItems),
  };
}

// Newer wins; on a tie the online copy (b) wins.
const isAuto = x => !!x.auto || x.name === 'Restored strategy';
export function merge(a, b, now) {
  // pick(p, q): which of two live copies wins; by default the newer one
  const map = (x = {}, y = {}, pick = (p, q) => p.t > q.t ? p : q) => {
    const out = {};
    for (const id of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const p = x[id], q = y[id];
      const w = !p ? q : !q ? p : p.del || q.del ? (p.t > q.t ? p : q) : pick(p, q);
      if (w.del && now - w.t > TOMB_DAYS * 86400e3) continue; // forget old deletions
      out[id] = w;
    }
    return out;
  };
  const one = (p, q) => (!p ? q : !q ? p : p.t > q.t ? p : q);
  return {
    lists: map(a.lists, b.lists),
    listOrder: one(a.listOrder, b.listOrder),
    inds: one(a.inds, b.inds),
    recent: one(a.recent, b.recent),
    drawings: map(a.drawings, b.drawings),
    trades: map(a.trades, b.trades),
    acct: one(a.acct, b.acct),
    // a strategy rebuilt from trades (auto) never replaces one with its real name
    wlItems: map(a.wlItems, b.wlItems),
    strats: map(a.strats, b.strats, (p, q) => isAuto(p) !== isAuto(q) ? (isAuto(p) ? q : p) : p.t > q.t ? p : q),
  };
}

export class GistSync {
  constructor({ getToken, store, getLocal, applyLocal, busy, onStatus }) {
    Object.assign(this, { getToken, store, getLocal, applyLocal, busy, onStatus });
    this.running = null;
    this.again = false;
  }
  get on() { return !!this.getToken(); }

  async api(path, opts = {}) {
    let r;
    try {
      r = await fetch(API + path, {
        ...opts,
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + this.getToken(), Accept: 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch { throw new Error('No connection to GitHub'); }
    if (r.status === 401) throw new Error('GitHub refused the token (expired or wrong). Create a new one.');
    if (r.status === 403 || r.status === 404) {
      const j = await r.json().catch(() => ({}));
      throw new Error(r.status === 404 && path.startsWith('/gists/') ? 'gone' : (j.message || 'GitHub refused access') + '. Make sure the token has the "gist" permission.');
    }
    if (!r.ok) throw new Error(`GitHub error ${r.status}`);
    return r.json();
  }

  // Check the token and find (or later create) the sync gist.
  async connect() {
    const user = await this.api('/user');
    this.store.set('sync.login', user.login);
    let id = null;
    for (let page = 1; page <= 3 && !id; page++) {
      const list = await this.api(`/gists?per_page=100&page=${page}`);
      const g = list.find(g => g.files && g.files[SYNC_FILE]);
      if (g) id = g.id;
      if (list.length < 100) break;
    }
    this.store.set('sync.gist', id);
    this.store.del('sync.shadow');
    return user.login;
  }

  async readRemote() {
    const id = this.store.get('sync.gist', null);
    if (!id) return null;
    let g;
    try { g = await this.api('/gists/' + id); } catch (e) { if (e.message === 'gone') { this.store.set('sync.gist', null); return null; } throw e; }
    const f = g.files && g.files[SYNC_FILE];
    if (!f) return null;
    let text = f.content;
    if (f.truncated) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
    try { const j = JSON.parse(text); return j.app === 'candledesk-sync' ? j.doc : null; } catch { return null; }
  }

  async writeRemote(doc) {
    const body = { files: { [SYNC_FILE]: { content: JSON.stringify({ app: 'candledesk-sync', v: 1, saved: new Date().toISOString(), doc }) } } };
    const id = this.store.get('sync.gist', null);
    if (id) { await this.api('/gists/' + id, { method: 'PATCH', body: JSON.stringify(body) }); return; }
    const g = await this.api('/gists', { method: 'POST', body: JSON.stringify({ description: 'CandleDesk sync data (watchlists, drawings, indicators)', public: false, ...body }) });
    this.store.set('sync.gist', g.id);
  }

  // One sync round. Calls made while a round is running are merged into one more round.
  sync() {
    if (!this.on) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try {
        do { this.again = false; await this.round(); } while (this.again);
        this.store.set('sync.last', Date.now());
        this.store.del('sync.err');
        this.onStatus('ok');
      } catch (e) {
        this.store.set('sync.err', e.message);
        this.onStatus('error', e.message);
      } finally { this.running = null; }
    })();
    return this.running;
  }

  async round() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = Date.now();
      const before = this.getLocal();
      const shadow = this.store.get('sync.shadow', null);
      const mine = stamp(before, shadow, now);
      const remote = await this.readRemote();
      // the person changed something while we were downloading: start over
      if (stable(this.getLocal()) !== stable(before) || this.busy()) { await new Promise(r => setTimeout(r, 1500)); continue; }
      const merged = remote ? merge(mine, remote, now) : mine;
      const changedHere = stable(merged) !== stable(mine);
      if (changedHere) this.applyLocal(merged);
      if (!remote || stable(merged) !== stable(remote)) await this.writeRemote(merged);
      this.store.set('sync.shadow', merged);
      return;
    }
  }
}
