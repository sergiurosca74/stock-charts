// Finnhub live trade stream (free plan). Sends each regular-hours trade to onTrade.
// Docs: wss://ws.finnhub.io?token=KEY, messages {type:'subscribe', symbol}.

export class LiveFeed {
  constructor({ getKey, onTrade, onState }) {
    this.getKey = getKey;
    this.onTrade = onTrade;
    this.onState = onState || (() => {});
    this.ws = null;
    this.want = new Set();   // symbols we want
    this.subbed = new Set(); // symbols subscribed on the open socket
    this.state = 'off';      // off | connecting | live | error
    this.lastTrade = 0;
    this.retry = 0;
    this.timer = null;
    this.error = '';
  }
  setState(s, err = '') { this.state = s; this.error = err; this.onState(s, err); }

  // Replace the wanted symbol set (max 50 on the free plan).
  watch(symbols) {
    this.want = new Set([...symbols].filter(Boolean).slice(0, 50));
    this.sync();
  }
  sync() {
    if (!this.ws || this.ws.readyState !== 1) return;
    for (const s of this.subbed) if (!this.want.has(s)) { this.send({ type: 'unsubscribe', symbol: s }); this.subbed.delete(s); }
    for (const s of this.want) if (!this.subbed.has(s)) { this.send({ type: 'subscribe', symbol: s }); this.subbed.add(s); }
  }
  send(o) { try { this.ws.send(JSON.stringify(o)); } catch {} }

  start() {
    const key = this.getKey();
    if (!key) { this.stop(); return; }
    if (this.ws && this.ws.readyState <= 1) return;
    clearTimeout(this.timer);
    this.setState('connecting');
    let ws;
    try { ws = new WebSocket(`wss://ws.finnhub.io?token=${encodeURIComponent(key)}`); }
    catch { this.setState('error', 'Could not open the live connection'); return this.later(); }
    this.ws = ws;
    this.subbed = new Set();
    ws.onopen = () => { this.retry = 0; this.setState('live'); this.sync(); };
    ws.onmessage = ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'trade' && Array.isArray(m.data)) {
        this.lastTrade = Date.now();
        for (const t of m.data) if (t && t.s && isFinite(t.p)) this.onTrade(t.s, +t.p, +t.t, +(t.v || 0));
      } else if (m.type === 'error') {
        this.setState('error', m.msg || 'Live data error');
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.state !== 'off') { this.setState('error', this.error || 'Live connection lost, reconnecting'); this.later(); }
    };
    ws.onerror = () => {};
  }
  later() {
    clearTimeout(this.timer);
    const wait = Math.min(60000, 2000 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.start(), wait);
  }
  stop() {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    this.subbed = new Set();
    if (ws) try { ws.close(); } catch {}
    this.setState('off');
  }
  // Live and actually receiving trades recently?
  get flowing() { return this.state === 'live' && Date.now() - this.lastTrade < 90000; }
}
