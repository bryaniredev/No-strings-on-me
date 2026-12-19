// Bézier curve ("pen") tool.
//   tap            → add a sharp point
//   press + drag   → add a curved point and pull out its handles
//   tap 1st point  → close the shape (it fills in)
//   tap last point again, "Done", or switch tool → finish
// While a curve is open for editing you can drag its points and handles, tap the line to add a
// point, and change a point between sharp and curved. Tapping an existing curve re-opens it.
//
// Stored as a path item with bez:true and 6 numbers per point: [inX, inY, x, y, outX, outY].
// All coordinates are in the part's rest space, like every other drawing.
import { app, on, emit, activeLayer, changed, selectPart } from '../app.js';
import { ed, drawTarget, contentChanged, worldsFor, partWorld, toScreen, requestRender } from '../editor.js';
import { checkpoint, discardCheckpoint } from '../history.js';
import { touchPart } from '../model.js';
import { apply, inv, matScale } from '../geom.js';
import { toast } from '../ui.js';

const lerp = (a, b, t) => a + (b - a) * t;
const count = (it) => it.pts.length / 6;
const anchor = (it, i) => [it.pts[i * 6 + 2], it.pts[i * 6 + 3]];
const handleIn = (it, i) => [it.pts[i * 6], it.pts[i * 6 + 1]];
const handleOut = (it, i) => [it.pts[i * 6 + 4], it.pts[i * 6 + 5]];
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

function setPt(it, i, k, x, y) {
  it.pts[i * 6 + k] = x;
  it.pts[i * 6 + k + 1] = y;
}

// smooth = the two handles point in opposite directions (and at least one is pulled out)
function inferType(it, i) {
  const a = anchor(it, i), hi = handleIn(it, i), ho = handleOut(it, i);
  if (same(a, hi) && same(a, ho)) return 'sharp';
  if (same(a, hi) || same(a, ho)) return 'corner';
  const ax = hi[0] - a[0], ay = hi[1] - a[1], bx = ho[0] - a[0], by = ho[1] - a[1];
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  const cross = (ax * by - ay * bx) / (la * lb);
  const dot = (ax * bx + ay * by) / (la * lb);
  return Math.abs(cross) < 0.02 && dot < 0 ? 'smooth' : 'corner';
}

// Cubic segment from point i to point j as [P0, P1, P2, P3]
function segment(it, i, j) {
  return [anchor(it, i), handleOut(it, i), handleIn(it, j), anchor(it, j)];
}

function bezAt(s, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * s[0][0] + b * s[1][0] + c * s[2][0] + d * s[3][0], a * s[0][1] + b * s[1][1] + c * s[2][1] + d * s[3][1]];
}

function segCount(it) {
  const n = count(it);
  return it.closed ? n : n - 1;
}

export const curve = {
  id: 'curve', name: 'Curve (Bézier)', icon: 'pen', key: 'p',
  s: null, // editing session { layer, part, item, types[], sel, dirty, created, idx }
  drag: null,

  // ---------- coordinates ----------
  world() {
    return partWorld(this.s.layer, this.s.part);
  },
  screenOf(world, x, y) {
    const [sx, sy] = apply(world, x, y);
    return toScreen(sx, sy);
  },
  rest(p) {
    return apply(inv(this.world()), p.x, p.y);
  },
  valid() {
    const s = this.s;
    return !!(s && app.project && app.project.layers.includes(s.layer) && s.layer.parts.includes(s.part) && s.part.items.includes(s.item));
  },

  // ---------- hit testing (in screen px) ----------
  hitHandles(p, tol) {
    const { item, sel } = this.s;
    if (sel == null || sel >= count(item)) return null;
    const w = this.world();
    const a = anchor(item, sel);
    for (const [kind, h] of [['out', handleOut(item, sel)], ['in', handleIn(item, sel)]]) {
      if (same(h, a)) continue;
      const [x, y] = this.screenOf(w, h[0], h[1]);
      if (Math.hypot(x - p.sx, y - p.sy) <= tol) return { kind, i: sel };
    }
    return null;
  },
  hitAnchors(item, world, p, tol) {
    let best = null, bd = tol;
    for (let i = 0; i < count(item); i++) {
      const a = anchor(item, i);
      const [x, y] = this.screenOf(world, a[0], a[1]);
      const d = Math.hypot(x - p.sx, y - p.sy);
      if (d <= bd) { bd = d; best = i; }
    }
    return best;
  },
  hitSegments(item, world, p, tol) {
    let best = null, bd = tol;
    const n = count(item);
    for (let i = 0; i < segCount(item); i++) {
      const sg = segment(item, i, (i + 1) % n);
      let prev = this.screenOf(world, sg[0][0], sg[0][1]);
      const STEPS = 32;
      for (let k = 1; k <= STEPS; k++) {
        const q = bezAt(sg, k / STEPS);
        const cur = this.screenOf(world, q[0], q[1]);
        // distance from p to the little line prev→cur
        const dx = cur[0] - prev[0], dy = cur[1] - prev[1];
        const l2 = dx * dx + dy * dy || 1;
        const tt = Math.max(0, Math.min(1, ((p.sx - prev[0]) * dx + (p.sy - prev[1]) * dy) / l2));
        const d = Math.hypot(prev[0] + dx * tt - p.sx, prev[1] + dy * tt - p.sy);
        if (d < bd) { bd = d; best = { i, t: (k - 1 + tt) / STEPS }; }
        prev = cur;
      }
    }
    return best;
  },

  // ---------- session ----------
  begin(layer, part, item, created) {
    if (!created) checkpoint();
    this.s = {
      layer, part, item, created, dirty: created,
      types: Array.from({ length: count(item) }, (_, i) => inferType(item, i)),
      sel: null,
    };
    emit('curve');
    requestRender();
  },
  touch() {
    this.s.dirty = true;
    touchPart(this.s.part);
    changed('content');
    requestRender();
  },
  finish() {
    const s = this.s;
    if (!s) return;
    this.s = null;
    this.drag = null;
    if (!app.project || !s.layer.parts.includes(s.part) || !s.part.items.includes(s.item)) { emit('curve'); requestRender(); return; }
    const it = s.item;
    const n = count(it);
    const useless = n < 2 || (n === 2 && !it.closed && same(anchor(it, 0), anchor(it, 1)));
    if (useless) {
      s.part.items.splice(s.part.items.indexOf(it), 1);
      touchPart(s.part);
      if (s.created) discardCheckpoint();
    } else {
      it.pts = it.pts.map((v) => Math.round(v * 100) / 100);
      if (!s.dirty) discardCheckpoint();
    }
    contentChanged(s.layer, s.part);
    emit('curve');
  },
  drop() {
    this.s = null;
    this.drag = null;
    emit('curve');
    requestRender();
  },

  // ---------- styling ----------
  applyStyle(it) {
    const st = app.settings;
    const sc = matScale(this.world()) || 1;
    if (it.closed && st.curveFill) {
      it.fill = st.color;
      it.stroke = st.shapeOutline ? st.outline : null;
      it.sw = st.outlineWidth / sc;
    } else {
      it.fill = null;
      it.stroke = st.color;
      it.sw = st.size / sc;
    }
  },

  // ---------- editing operations (also used by the options bar) ----------
  setClosed(closed) {
    if (!this.s) return;
    const it = this.s.item;
    if (closed && count(it) < 2) return;
    it.closed = closed;
    this.applyStyle(it);
    this.touch();
    emit('curve');
  },
  deletePoint() {
    const s = this.s;
    if (!s || s.sel == null) return;
    s.item.pts.splice(s.sel * 6, 6);
    s.types.splice(s.sel, 1);
    const n = count(s.item);
    if (n < 2) {
      s.item.closed = false;
      this.applyStyle(s.item);
    }
    s.sel = n ? Math.min(s.sel, n - 1) : null;
    this.touch();
    if (!n) { this.finish(); return; }
    emit('curve');
  },
  setPointType(type) {
    const s = this.s;
    if (!s || s.sel == null) return;
    const it = s.item, i = s.sel, n = count(it);
    const a = anchor(it, i);
    if (type === 'sharp') {
      setPt(it, i, 0, a[0], a[1]);
      setPt(it, i, 4, a[0], a[1]);
    } else {
      // curved: align handles along the direction from the previous to the next point
      const prev = i > 0 ? anchor(it, i - 1) : it.closed ? anchor(it, n - 1) : null;
      const next = i < n - 1 ? anchor(it, i + 1) : it.closed ? anchor(it, 0) : null;
      let dx, dy;
      const ho = handleOut(it, i), hi = handleIn(it, i);
      if (!same(ho, a)) { dx = ho[0] - a[0]; dy = ho[1] - a[1]; } else if (!same(hi, a)) { dx = a[0] - hi[0]; dy = a[1] - hi[1]; } else {
        const p0 = prev || a, p1 = next || a;
        dx = p1[0] - p0[0]; dy = p1[1] - p0[1];
      }
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const lenIn = same(hi, a) ? (prev ? Math.hypot(prev[0] - a[0], prev[1] - a[1]) / 3 : 20) : Math.hypot(hi[0] - a[0], hi[1] - a[1]);
      const lenOut = same(ho, a) ? (next ? Math.hypot(next[0] - a[0], next[1] - a[1]) / 3 : 20) : Math.hypot(ho[0] - a[0], ho[1] - a[1]);
      setPt(it, i, 0, a[0] - dx * lenIn, a[1] - dy * lenIn);
      setPt(it, i, 4, a[0] + dx * lenOut, a[1] + dy * lenOut);
    }
    s.types[i] = type;
    this.touch();
    emit('curve');
  },
  insertPoint(i, t) {
    const s = this.s, it = s.item, n = count(it);
    const j = (i + 1) % n;
    const [P0, P1, P2, P3] = segment(it, i, j);
    const L = (a, b) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
    const P01 = L(P0, P1), P12 = L(P1, P2), P23 = L(P2, P3);
    const P012 = L(P01, P12), P123 = L(P12, P23), P = L(P012, P123);
    setPt(it, i, 4, P01[0], P01[1]);
    setPt(it, j, 0, P23[0], P23[1]);
    const at = i + 1;
    it.pts.splice(at * 6, 0, P012[0], P012[1], P[0], P[1], P123[0], P123[1]);
    s.types.splice(at, 0, inferType(it, at));
    s.sel = at;
    this.touch();
    return at;
  },

  // ---------- pointer ----------
  down(p) {
    const tol = p.type === 'touch' ? 24 : 15;
    if (this.s && !this.valid()) this.drop();
    const start = { sx: p.sx, sy: p.sy, moved: false };
    if (this.s) {
      const s = this.s;
      const it = s.item;
      const w = this.world();
      const hh = this.hitHandles(p, tol);
      if (hh) { this.drag = { ...start, kind: hh.kind, i: hh.i }; return; }
      const ai = this.hitAnchors(it, w, p, tol);
      if (ai != null) {
        const n = count(it);
        const kind = !it.closed && ai === 0 && n >= 2 ? 'first' : !it.closed && ai === n - 1 && s.sel === ai ? 'last' : 'anchor';
        s.sel = ai;
        this.drag = { ...start, kind, i: ai };
        emit('curve');
        requestRender();
        return;
      }
      const sg = this.hitSegments(it, w, p, tol);
      if (sg) {
        const at = this.insertPoint(sg.i, sg.t);
        this.drag = { ...start, kind: 'anchor', i: at };
        emit('curve');
        return;
      }
      if (it.closed) { this.finish(); return; }
      // add a new point at the end of the open curve
      const [rx, ry] = this.rest(p);
      it.pts.push(rx, ry, rx, ry, rx, ry);
      s.types.push('sharp');
      s.sel = count(it) - 1;
      this.drag = { ...start, kind: 'new', i: s.sel };
      this.touch();
      emit('curve');
      return;
    }
    // no curve open: re-open an existing curve if the tap is on one (on the active layer)
    const layer = activeLayer();
    if (layer && layer.visible && !layer.locked) {
      const worlds = worldsFor(layer);
      for (let k = layer.parts.length - 1; k >= 0; k--) {
        const part = layer.parts[k];
        const w = worlds.get(part.id);
        if (!w || part.visible === false) continue;
        for (let m = part.items.length - 1; m >= 0; m--) {
          const it = part.items[m];
          if (!it.bez || it.erase) continue;
          const ai = this.hitAnchors(it, w, p, tol);
          if (ai != null || this.hitSegments(it, w, p, tol)) {
            if (app.activePartId !== part.id) selectPart(layer.id, part.id);
            this.begin(layer, part, it, false);
            this.s.sel = ai;
            emit('curve');
            return;
          }
        }
      }
    }
    // start a new curve
    const t = drawTarget();
    if (!t) return;
    const [rx, ry] = apply(t.inv, p.x, p.y);
    checkpoint();
    const it = { type: 'path', bez: true, pts: [rx, ry, rx, ry, rx, ry], closed: false, fill: null, stroke: app.settings.color, sw: 1 };
    t.part.items.push(it);
    this.begin(t.layer, t.part, it, true);
    this.applyStyle(it);
    this.s.sel = 0;
    this.drag = { ...start, kind: 'new', i: 0 };
    this.touch();
    emit('curve');
  },

  move(p) {
    const d = this.drag;
    if (!d || !this.s || !this.valid()) return;
    if (!d.moved && Math.hypot(p.sx - d.sx, p.sy - d.sy) < 6) return;
    d.moved = true;
    const s = this.s, it = s.item, i = d.i;
    const [rx, ry] = this.rest(p);
    const a = anchor(it, i);
    if (d.kind === 'new') {
      // pulling out a curved point: the handle follows the pen, the other one mirrors it
      setPt(it, i, 4, rx, ry);
      setPt(it, i, 0, 2 * a[0] - rx, 2 * a[1] - ry);
      s.types[i] = 'smooth';
    } else if (d.kind === 'in' || d.kind === 'out') {
      const k = d.kind === 'in' ? 0 : 4, ok = d.kind === 'in' ? 4 : 0;
      setPt(it, i, k, rx, ry);
      if (s.types[i] === 'smooth') {
        const o = d.kind === 'in' ? handleOut(it, i) : handleIn(it, i);
        const len = Math.hypot(o[0] - a[0], o[1] - a[1]);
        const dx = a[0] - rx, dy = a[1] - ry, l = Math.hypot(dx, dy) || 1;
        const L = len > 1e-6 ? len : l;
        setPt(it, i, ok, a[0] + (dx / l) * L, a[1] + (dy / l) * L);
      } else if (s.types[i] === 'sharp') s.types[i] = 'corner';
    } else {
      // move the point, its handles come along
      const dx = rx - a[0], dy = ry - a[1];
      for (let k = 0; k < 6; k += 2) setPt(it, i, k, it.pts[i * 6 + k] + dx, it.pts[i * 6 + k + 1] + dy);
    }
    this.touch();
  },

  up() {
    const d = this.drag;
    this.drag = null;
    if (!d || !this.s || !this.valid()) return;
    if (!d.moved && d.kind === 'first') {
      this.setClosed(true);
      toast('Shape closed. Tap outside it (or Done) when finished.', 2600);
    } else if (!d.moved && d.kind === 'last') {
      this.finish();
      return;
    }
    if (d.moved || d.kind === 'new') {
      contentChanged(this.s.layer, this.s.part);
    }
    emit('curve');
  },

  cancel() {
    // a pointer was cancelled (palm, second finger): keep the curve, just stop dragging
    this.drag = null;
    requestRender();
  },

  // ---------- drawing the points and handles ----------
  overlay(ctx) {
    if (!this.s || !this.valid()) return;
    const { item, sel } = this.s;
    const w = this.world();
    const dpr = ed.dpr;
    const S = (x, y) => {
      const [a, b] = this.screenOf(w, x, y);
      return [a * dpr, b * dpr];
    };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const n = count(item);
    // thin guide along the curve so it is visible on any colour
    if (n >= 2) {
      ctx.beginPath();
      const a0 = S(...anchor(item, 0));
      ctx.moveTo(a0[0], a0[1]);
      for (let i = 0; i < segCount(item); i++) {
        const sg = segment(item, i, (i + 1) % n).map((q) => S(q[0], q[1]));
        ctx.bezierCurveTo(sg[1][0], sg[1][1], sg[2][0], sg[2][1], sg[3][0], sg[3][1]);
      }
      ctx.strokeStyle = 'rgba(76,195,255,0.9)';
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
    }
    // handles of the selected point
    if (sel != null && sel < n) {
      const a = S(...anchor(item, sel));
      for (const h of [handleIn(item, sel), handleOut(item, sel)]) {
        if (same(h, anchor(item, sel))) continue;
        const hs = S(h[0], h[1]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(hs[0], hs[1]);
        ctx.strokeStyle = '#4cc3ff';
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hs[0], hs[1], 6 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.stroke();
      }
    }
    // points
    for (let i = 0; i < n; i++) {
      const [x, y] = S(...anchor(item, i));
      const r = (i === sel ? 7 : 6) * dpr;
      if (i === 0 && !item.closed && n >= 2) {
        // ring around the first point: tap it to close the shape
        ctx.beginPath();
        ctx.arc(x, y, 13 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,138,61,0.95)';
        ctx.lineWidth = 2 * dpr;
        ctx.stroke();
      }
      ctx.beginPath();
      if (this.s.types[i] === 'smooth') ctx.arc(x, y, r, 0, Math.PI * 2);
      else ctx.rect(x - r, y - r, r * 2, r * 2);
      ctx.fillStyle = i === sel ? '#4cc3ff' : '#fff';
      ctx.fill();
      ctx.strokeStyle = '#1a73c7';
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
    }
  },
};

export const curveSession = () => curve.s;

// Keep the session honest when the rest of the app changes underneath it.
on('project', () => { if (curve.s) curve.drop(); }); // undo / redo / open
on('tool', () => { if (curve.s && !(app.mode === 'draw' && app.tools.draw === 'curve')) curve.finish(); });
on('mode', () => { if (curve.s) curve.finish(); });
on('selection', () => { if (curve.s && (app.activePartId !== curve.s.part.id || app.activeLayerId !== curve.s.layer.id)) curve.finish(); });
on('settings', (k) => {
  if (!curve.s || !curve.valid()) return;
  if (['color', 'size', 'shapeOutline', 'outline', 'outlineWidth', 'curveFill'].includes(k)) {
    curve.applyStyle(curve.s.item);
    curve.touch();
  }
});
