// Custom layers drawn on the main chart pane: volume profile and user drawings.
import { volumeProfile } from './indicators.js';

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

function rgba(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

class Base {
  constructor() { this._views = [{ zOrder: () => this.z, renderer: () => ({ draw: t => this.draw(t), drawBackground: t => this.drawBg(t) }) }]; }
  attached(p) { this.chart = p.chart; this.series = p.series; this.requestUpdate = p.requestUpdate; }
  detached() { this.chart = null; }
  paneViews() { return this._views; }
  updateAllViews() {}
  draw() {}
  drawBg() {}
  redraw() { this.requestUpdate && this.requestUpdate(); }
}

// ---------------- volume profile ----------------
export class VolumeProfile extends Base {
  constructor(ctrl) { super(); this.ctrl = ctrl; this.z = 'bottom'; this.opts = null; }
  drawBg(target) {
    const o = this.opts, bars = this.ctrl.bars;
    if (!o || !this.chart || !bars.length) return;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r) return;
    const vp = volumeProfile(bars, r.from, r.to, Math.max(8, Math.min(120, o.rows | 0)), Math.max(10, Math.min(100, o.va)) / 100);
    if (!vp) return;
    const th = this.ctrl.theme;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const W = mediaSize.width, maxW = W * 0.24;
      vp.bins.forEach((b, k) => {
        const y1 = this.series.priceToCoordinate(b.hi), y2 = this.series.priceToCoordinate(b.lo);
        if (y1 == null || y2 == null) return;
        const h = Math.max(1, y2 - y1 - 1);
        const inVA = k >= vp.vaLo && k <= vp.vaHi;
        const a = inVA ? 0.42 : 0.18;
        const wu = (b.up / vp.max) * maxW, wd = (b.down / vp.max) * maxW;
        ctx.fillStyle = rgba(th.up, a);
        ctx.fillRect(W - wu - wd, y1, wu, h);
        ctx.fillStyle = rgba(th.down, a);
        ctx.fillRect(W - wd, y1, wd, h);
      });
      const pb = vp.bins[vp.poc];
      const py = this.series.priceToCoordinate((pb.lo + pb.hi) / 2);
      if (py != null) {
        ctx.strokeStyle = o.color || '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillStyle = o.color || '#38bdf8';
        ctx.fillText('POC', 6, py - 4);
      }
    });
  }
}

// ---------------- drawings ----------------
export class Drawings extends Base {
  constructor(ctrl) {
    super();
    this.ctrl = ctrl; // provides bars, sec, theme
    this.z = 'top';
    this.items = [];
    this.selected = null;
    this.preview = null;
    this._axis = [];
  }
  // time <-> logical index (handles drawings outside the loaded data)
  tToL(t) {
    const a = this.ctrl.bars, n = a.length, s = this.ctrl.sec;
    if (!n) return null;
    if (t <= a[0].time) return (t - a[0].time) / s;
    if (t >= a[n - 1].time) return n - 1 + (t - a[n - 1].time) / s;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m].time <= t) lo = m; else hi = m; }
    return lo + (t - a[lo].time) / (a[hi].time - a[lo].time);
  }
  lToT(l) {
    const a = this.ctrl.bars, n = a.length, s = this.ctrl.sec;
    if (!n) return 0;
    if (l <= 0) return a[0].time + l * s;
    if (l >= n - 1) return a[n - 1].time + (l - (n - 1)) * s;
    const i = Math.floor(l);
    return a[i].time + (l - i) * (a[i + 1].time - a[i].time);
  }
  xy(pt) {
    const l = this.tToL(pt.t);
    if (l == null) return null;
    const x = this.chart.timeScale().logicalToCoordinate(l);
    const y = this.series.priceToCoordinate(pt.p);
    return x == null || y == null ? null : { x, y };
  }
  all() { return this.preview ? [...this.items, this.preview] : this.items; }

  priceAxisViews() {
    const th = this.ctrl.theme;
    this._axis = this.all().filter(d => d.type === 'hline').map(d => ({
      coordinate: () => this.series.priceToCoordinate(d.pts[0].p) ?? -100,
      text: () => this.series.priceFormatter().format(d.pts[0].p),
      textColor: () => '#fff',
      backColor: () => d.color || th.accent,
    }));
    return this._axis;
  }

  draw(target) {
    if (!this.chart || !this.ctrl.bars.length) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.W = mediaSize.width; this.H = mediaSize.height;
      for (const d of this.all()) this.drawOne(ctx, d, d === this.selected || d === this.preview);
    });
  }

  drawOne(ctx, d, sel) {
    const th = this.ctrl.theme, W = this.W, H = this.H;
    const col = d.color || th.accent;
    const P = d.pts.map(p => this.xy(p));
    if (P.some(p => !p)) return;
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.lineWidth = d.width || 2;
    ctx.lineCap = 'round';
    const line = (a, b) => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };
    const handles = [];
    switch (d.type) {
      case 'trend': {
        let [a, b] = P;
        line(a, b);
        if (d.ext) { // extend to the right
          const dx = b.x - a.x, dy = b.y - a.y;
          if (Math.abs(dx) > 0.5) { const k = ((dx > 0 ? W : 0) - b.x) / dx; ctx.setLineDash([4, 4]); line(b, { x: b.x + dx * k, y: b.y + dy * k }); ctx.setLineDash([]); }
        }
        handles.push(a, b);
        break;
      }
      case 'hline': line({ x: 0, y: P[0].y }, { x: W, y: P[0].y }); handles.push({ x: Math.min(W - 24, Math.max(24, P[0].x)), y: P[0].y }); break;
      case 'vline': line({ x: P[0].x, y: 0 }, { x: P[0].x, y: H }); handles.push({ x: P[0].x, y: Math.min(H - 24, Math.max(24, P[0].y)) }); break;
      case 'rect': {
        const [a, b] = P;
        ctx.fillStyle = rgba(col, 0.14);
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        handles.push(a, b);
        break;
      }
      case 'fib': {
        const [a, b] = P;
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x, x0 + 40);
        const fmt = this.series.priceFormatter();
        ctx.font = '11px system-ui, sans-serif';
        ctx.lineWidth = Math.max(1, (d.width || 2) - 1);
        let prevY = null;
        FIB.forEach((lv, i) => {
          const price = d.pts[1].p - (d.pts[1].p - d.pts[0].p) * lv;
          const y = this.series.priceToCoordinate(price);
          if (y == null) return;
          if (prevY != null) { ctx.fillStyle = rgba(col, i % 2 ? 0.07 : 0.13); ctx.fillRect(x0, Math.min(prevY, y), x1 - x0, Math.abs(y - prevY)); }
          ctx.strokeStyle = col;
          line({ x: x0, y }, { x: x1, y });
          ctx.fillStyle = col;
          ctx.fillText(`${lv} (${fmt.format(price)})`, x0 + 4, y - 3);
          prevY = y;
        });
        ctx.setLineDash([3, 4]); line(a, b); ctx.setLineDash([]);
        handles.push(a, b);
        break;
      }
      case 'text': {
        const p = P[0];
        ctx.font = '600 14px system-ui, sans-serif';
        const w = ctx.measureText(d.text || '').width;
        d._box = { x: p.x - 4, y: p.y - 18, w: w + 8, h: 24 };
        ctx.fillStyle = rgba(th.bg, 0.8);
        ctx.fillRect(d._box.x, d._box.y, d._box.w, d._box.h);
        ctx.fillStyle = col;
        ctx.fillText(d.text || '', p.x, p.y);
        if (sel) { ctx.lineWidth = 1; ctx.strokeRect(d._box.x, d._box.y, d._box.w, d._box.h); }
        handles.push(p);
        break;
      }
    }
    d._handles = handles;
    if (sel) {
      for (const h of handles) {
        ctx.beginPath(); ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = th.bg; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
      }
    }
  }

  // Returns { d, handle } for the drawing under the point, or null.
  hit(x, y, tol) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const d = this.items[i];
      const P = d.pts.map(p => this.xy(p));
      if (P.some(p => !p)) continue;
      if (d === this.selected && d._handles) {
        for (let k = 0; k < d._handles.length; k++) {
          const h = d._handles[k];
          if (Math.hypot(h.x - x, h.y - y) <= tol + 4) return { d, handle: d.type === 'hline' || d.type === 'vline' ? 0 : k };
        }
      }
      let on = false;
      switch (d.type) {
        case 'trend': on = segDist(x, y, P[0], P[1]) <= tol; break;
        case 'hline': on = Math.abs(y - P[0].y) <= tol; break;
        case 'vline': on = Math.abs(x - P[0].x) <= tol; break;
        case 'rect': case 'fib': {
          const x0 = Math.min(P[0].x, P[1].x) - tol, x1 = Math.max(P[0].x, P[1].x, P[0].x + 40) + tol;
          const y0 = Math.min(P[0].y, P[1].y) - tol, y1 = Math.max(P[0].y, P[1].y) + tol;
          on = x >= x0 && x <= x1 && y >= y0 && y <= y1;
          break;
        }
        case 'text': { const b = d._box; on = b && x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol; break; }
      }
      if (on) return { d, handle: -1 };
    }
    return null;
  }
}

function segDist(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  let t = L ? ((x - a.x) * dx + (y - a.y) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

// ---------------- pointer interaction for drawings ----------------
// The chart library listens to mouse/touch events; we listen to pointer events
// in the capture phase and swallow the mouse/touch events we handle ourselves.
export class DrawController {
  constructor({ el, chart, series, layer, getTool, setTool, magnet, onChange, onSelect, askText, getWidth }) {
    Object.assign(this, { el, chart, series, layer, getTool, setTool, magnet, onChange, onSelect, askText, getWidth });
    this.block = false;
    this.act = null; // current action
    el.addEventListener('pointerdown', e => this.down(e), { capture: true });
    for (const ev of ['mousedown', 'touchstart']) {
      el.addEventListener(ev, e => { if (this.block) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
    }
    window.addEventListener('pointermove', e => this.move(e));
    window.addEventListener('pointerup', e => this.up(e));
    window.addEventListener('pointercancel', () => this.cancel());
    el.addEventListener('pointermove', e => this.hover(e));
  }
  pos(e) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  inPane(p) {
    const w = this.chart.timeScale().width();
    const h = this.chart.paneSize(0).height;
    return p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h;
  }
  // screen -> {t, p}, with optional magnet snapping to OHLC
  toPt(p) {
    const L = this.layer;
    let l = this.chart.timeScale().coordinateToLogical(p.x);
    let price = this.series.coordinateToPrice(p.y);
    if (l == null || price == null) return null;
    const bars = L.ctrl.bars;
    if (this.magnet()) {
      const i = Math.round(l);
      if (i >= 0 && i < bars.length) {
        const b = bars[i];
        let best = null, bd = 28;
        for (const v of [b.open, b.high, b.low, b.close]) {
          const dy = Math.abs(this.series.priceToCoordinate(v) - p.y);
          if (dy < bd) { bd = dy; best = v; }
        }
        if (best != null) { price = best; l = i; }
      }
    }
    return { t: L.lToT(l), p: price };
  }
  tol(e) { return e.pointerType === 'mouse' ? 6 : 14; }

  down(e) {
    if (e.button > 0) return;
    const p = this.pos(e);
    if (!this.inPane(p)) return;
    const tool = this.getTool();
    const L = this.layer;
    if (tool) {
      const pt = this.toPt(p);
      if (!pt) return;
      this.grab(e);
      if (this.act && this.act.kind === 'await2') { // second tap of a two-point drawing
        this.act.d.pts[1] = pt;
        this.act = { kind: 'create', d: this.act.d, start: p, moved: true, second: true };
        L.redraw();
        return;
      }
      const d = { id: Math.random().toString(36).slice(2, 9), type: tool, pts: [pt, { ...pt }], color: null, width: this.getWidth ? this.getWidth() : 2 };
      if (tool === 'hline' || tool === 'vline' || tool === 'text') d.pts = [pt];
      L.preview = d;
      this.act = { kind: 'create', d, start: p, moved: false };
      L.redraw();
      return;
    }
    const h = L.hit(p.x, p.y, this.tol(e));
    if (h) {
      this.grab(e);
      this.select(h.d);
      this.act = { kind: 'drag', d: h.d, handle: h.handle, start: p, orig: h.d.pts.map(q => ({ ...q })), moved: false };
    } else if (L.selected) {
      this.select(null);
    }
  }
  grab(e) { this.block = true; this.pid = e.pointerId; e.preventDefault(); e.stopPropagation(); }

  move(e) {
    const a = this.act;
    if (!a || a.kind === 'await2' || e.pointerId !== this.pid) return;
    const p = this.pos(e);
    if (Math.hypot(p.x - a.start.x, p.y - a.start.y) > 5) a.moved = true;
    if (!a.moved) return;
    const L = this.layer;
    if (a.kind === 'create') {
      const pt = this.toPt(p);
      if (!pt) return;
      if (a.d.pts.length === 2) a.d.pts[1] = pt; else a.d.pts[0] = pt;
      L.redraw();
    } else if (a.kind === 'drag') {
      if (a.handle >= 0) {
        const pt = this.toPt(p);
        if (pt) a.d.pts[a.handle] = a.d.type === 'hline' ? { t: a.orig[0].t, p: pt.p } : a.d.type === 'vline' ? { t: pt.t, p: a.orig[0].p } : pt;
      } else {
        const ts = this.chart.timeScale();
        const l0 = ts.coordinateToLogical(a.start.x), l1 = ts.coordinateToLogical(p.x);
        const p0 = this.series.coordinateToPrice(a.start.y), p1 = this.series.coordinateToPrice(p.y);
        if (l0 == null || l1 == null || p0 == null || p1 == null) return;
        a.d.pts = a.orig.map(q => ({ t: L.lToT(L.tToL(q.t) + (l1 - l0)), p: q.p + (p1 - p0) }));
      }
      L.redraw();
    }
  }
  hover(e) { // desktop: show the second point following the mouse
    const a = this.act;
    if (!a || a.kind !== 'await2') return;
    const pt = this.toPt(this.pos(e));
    if (pt) { a.d.pts[1] = pt; this.layer.redraw(); }
  }

  async up(e) {
    const a = this.act;
    if (!a || a.kind === 'await2' || e.pointerId !== this.pid) return;
    this.block = false;
    const L = this.layer;
    if (a.kind === 'create') {
      if (a.d.pts.length === 2 && !a.moved && !a.second) { // tap: wait for the second point
        this.act = { kind: 'await2', d: a.d };
        return;
      }
      this.act = null;
      L.preview = null;
      if (a.d.type === 'text') {
        const txt = await this.askText('');
        if (!txt) { L.redraw(); this.setTool(null); return; }
        a.d.text = txt;
      }
      this.onChange('before');
      L.items.push(a.d);
      this.setTool(null);
      this.select(a.d);
      this.onChange('after');
    } else if (a.kind === 'drag') {
      this.act = null;
      if (a.moved) {
        const now = a.d.pts;
        a.d.pts = a.orig; this.onChange('before'); a.d.pts = now;
        this.onChange('after');
      }
    }
  }
  cancel() {
    if (this.act && this.act.kind === 'drag') this.act.d.pts = this.act.orig;
    this.act = null; this.block = false; this.layer.preview = null; this.layer.redraw();
  }
  reset() { this.act = null; this.block = false; this.layer.preview = null; this.layer.redraw(); }
  select(d) { this.layer.selected = d; this.layer.redraw(); this.onSelect(d); }
}
