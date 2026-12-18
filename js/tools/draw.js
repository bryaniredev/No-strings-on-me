// Drawing tools. Everything drawn is stored as vectors in the active part's rest space.
import { app, emit, activeLayer, activePart } from '../app.js';
import {
  ed, drawTarget, contentChanged, baseMatrix, worldsFor, drawBoxHandles, requestRender,
} from '../editor.js';
import { checkpoint } from '../history.js';
import { drawItem } from '../render.js';
import {
  apply, inv, mul, clamp, matScale, simplifyPts, polyArea, ellipsePts, angleOf, translateM, scaleM,
  rotateM, aboutPoint, dist, transformPts,
} from '../geom.js';
import { partBBox, layerBBox, transformPartGeometry, transformLayerGeometry } from '../model.js';
import { toast } from '../ui.js';

function drawLive(ctx, world, item) {
  const m = mul(baseMatrix(), world);
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
  drawItem(ctx, item, app.project);
}

const restMinDist = (t) => 0.6 / (ed.view.zoom * matScale(t.world));

// ---------------- brush & eraser ----------------
function makeStrokeTool(opts) {
  return {
    ...opts,
    coalesce: true,
    cur: null,
    t: null,
    down(p) {
      const t = drawTarget();
      if (!t) return;
      this.t = t;
      const s = app.settings;
      const sc = matScale(t.world);
      const usePressure = p.type === 'pen' && s.pressure;
      this.cur = this.erase
        ? { type: 'stroke', pts: [], color: '#000', w: s.eraserSize / sc, pr: usePressure, erase: true }
        : { type: 'stroke', pts: [], color: s.color, w: s.size / sc, pr: usePressure };
      this.sm = null;
      this.pmin = Infinity;
      this.pmax = -Infinity;
      this.add(p, true);
    },
    add(p, force) {
      const [rx, ry] = apply(this.t.inv, p.x, p.y);
      const k = 1 - app.settings.smoothing * 0.85;
      if (!this.sm) this.sm = [rx, ry];
      else {
        this.sm[0] += (rx - this.sm[0]) * k;
        this.sm[1] += (ry - this.sm[1]) * k;
      }
      const pts = this.cur.pts;
      const n = pts.length;
      const pr = this.cur.pr ? clamp(p.pressure || 0.5, 0.02, 1) : 1;
      if (!force && n >= 3) {
        const md = restMinDist(this.t);
        if (dist(pts[n - 3], pts[n - 2], this.sm[0], this.sm[1]) < md) return;
      }
      this.pmin = Math.min(this.pmin, pr);
      this.pmax = Math.max(this.pmax, pr);
      pts.push(this.sm[0], this.sm[1], pr);
    },
    move(p) {
      if (this.cur) this.add(p);
    },
    up(p) {
      if (!this.cur) return;
      const cur = this.cur;
      this.cur = null;
      const [rx, ry] = apply(this.t.inv, p.x, p.y);
      const n = cur.pts.length;
      if (n >= 3 && dist(cur.pts[n - 3], cur.pts[n - 2], rx, ry) > restMinDist(this.t)) {
        cur.pts.push(rx, ry, cur.pts[n - 1]);
      }
      if (cur.pr && this.pmax - this.pmin < 0.04) cur.pr = false;
      if (!cur.pr) {
        for (let i = 2; i < cur.pts.length; i += 3) cur.pts[i] = 1;
        cur.pts = simplifyPts(cur.pts, 0.25 / (ed.view.zoom * matScale(this.t.world)), 3);
      }
      cur.pts = cur.pts.map((v) => Math.round(v * 100) / 100);
      checkpoint();
      this.t.part.items.push(cur);
      contentChanged(this.t.layer, this.t.part);
    },
    cancel() {
      this.cur = null;
      requestRender();
    },
    overlay(ctx) {
      if (!this.cur) return;
      if (this.erase) {
        const ghost = { ...this.cur, erase: false, color: 'rgba(255,255,255,0.55)' };
        drawLive(ctx, this.t.world, ghost);
      } else drawLive(ctx, this.t.world, this.cur);
    },
  };
}

export const brush = makeStrokeTool({ id: 'brush', name: 'Brush', icon: 'brush', key: 'b', erase: false });
export const eraser = makeStrokeTool({ id: 'eraser', name: 'Eraser', icon: 'eraser', key: 'e', erase: true });

// ---------------- shape fill (freehand filled shape, the classic paper cut-out look) ----------------
export const shape = {
  id: 'shape', name: 'Shape fill', icon: 'blob', key: 'f', coalesce: true,
  cur: null,
  down(p) {
    const t = drawTarget();
    if (!t) return;
    this.t = t;
    const s = app.settings;
    const sc = matScale(t.world);
    const [rx, ry] = apply(t.inv, p.x, p.y);
    this.cur = {
      type: 'path', pts: [rx, ry], closed: true, smooth: true,
      fill: s.color, stroke: s.shapeOutline ? s.outline : null, sw: s.outlineWidth / sc,
    };
  },
  move(p) {
    if (!this.cur) return;
    const [rx, ry] = apply(this.t.inv, p.x, p.y);
    const pts = this.cur.pts, n = pts.length;
    if (dist(pts[n - 2], pts[n - 1], rx, ry) >= restMinDist(this.t) * 2) pts.push(rx, ry);
  },
  up() {
    if (!this.cur) return;
    const cur = this.cur;
    this.cur = null;
    cur.pts = simplifyPts(cur.pts, 0.9 / (ed.view.zoom * matScale(this.t.world)), 2).map((v) => Math.round(v * 100) / 100);
    if (cur.pts.length < 6 || Math.abs(polyArea(cur.pts)) < 4) return;
    checkpoint();
    this.t.part.items.push(cur);
    contentChanged(this.t.layer, this.t.part);
  },
  cancel() { this.cur = null; },
  overlay(ctx) {
    if (this.cur && this.cur.pts.length >= 4) drawLive(ctx, this.t.world, this.cur);
  },
};

// ---------------- line / rectangle / ellipse ----------------
function makeDragShape(id, name, iconName, key, build) {
  return {
    id, name, icon: iconName, key,
    a: null,
    down(p) {
      const t = drawTarget();
      if (!t) return;
      this.t = t;
      this.a = [p.x, p.y];
      this.b = [p.x, p.y];
    },
    move(p) {
      if (this.a) this.b = [p.x, p.y];
    },
    item() {
      const s = app.settings;
      const sc = matScale(this.t.world);
      const stagePts = build(this.a, this.b);
      const pts = transformPts(this.t.inv, stagePts, 2).map((v) => Math.round(v * 100) / 100);
      if (id === 'line') return { type: 'path', pts, closed: false, smooth: false, fill: null, stroke: s.color, sw: s.size / sc };
      return {
        type: 'path', pts, closed: true, smooth: id === 'ellipse',
        fill: s.color, stroke: s.shapeOutline ? s.outline : null, sw: s.outlineWidth / sc,
      };
    },
    up() {
      if (!this.a) return;
      const big = dist(this.a[0], this.a[1], this.b[0], this.b[1]) * ed.view.zoom > 4;
      if (big) {
        const it = this.item();
        checkpoint();
        this.t.part.items.push(it);
        contentChanged(this.t.layer, this.t.part);
      }
      this.a = null;
    },
    cancel() { this.a = null; },
    overlay(ctx) {
      if (!this.a) return;
      drawLive(ctx, this.t.world, this.item());
    },
  };
}

export const line = makeDragShape('line', 'Line', 'line', 'l', (a, b) => [a[0], a[1], b[0], b[1]]);
export const rect = makeDragShape('rect', 'Rectangle', 'rect', 'r', (a, b) => [a[0], a[1], b[0], a[1], b[0], b[1], a[0], b[1]]);
export const ellipse = makeDragShape('ellipse', 'Ellipse', 'ellipse', 'o', (a, b) =>
  ellipsePts((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 40));

// ---------------- colour picker ----------------
export const picker = {
  id: 'picker', name: 'Colour picker', icon: 'picker', key: 'i', fingerAlways: true,
  sample(p) {
    const d = ed.dpr;
    const px = ed.ctx.getImageData(Math.round(p.sx * d), Math.round(p.sy * d), 1, 1).data;
    const hex = '#' + [px[0], px[1], px[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    app.settings.color = hex;
    emit('settings');
  },
  down(p) { this.sample(p); },
  move(p) { this.sample(p); },
  up() { toast(`Colour picked: ${app.settings.color}`); },
};

// ---------------- transform (move / scale / rotate drawn content) ----------------
export const transform = {
  id: 'transform', name: 'Transform', icon: 'transform', key: 'v', fingerAlways: true,
  st: null,
  handles: null,
  target() {
    const layer = activeLayer();
    if (!layer || layer.locked || !layer.visible) return null;
    const worlds = worldsFor(layer);
    if (app.settings.transformTarget === 'layer' || !activePart()) {
      const bb = layerBBox(layer);
      return bb ? { layer, parts: layer.parts, bb, m: worlds.layerMatrix, whole: true } : null;
    }
    const part = activePart();
    const bb = partBBox(part);
    return bb ? { layer, parts: [part], bb, m: worlds.get(part.id), whole: false } : null;
  },
  down(p) {
    const t = this.target();
    if (!t) { toast('Select a layer with something drawn on it first.'); return; }
    const im = inv(t.m);
    const [rx, ry] = apply(im, p.x, p.y);
    const cx = t.bb.x + t.bb.w / 2, cy = t.bb.y + t.bb.h / 2;
    let mode = 'move';
    const h = this.handles;
    const near = (q) => q && Math.hypot(q[0] - p.sx, q[1] - p.sy) < (p.type === 'touch' ? 26 : 16);
    if (h) {
      if (near(h.rot)) mode = 'rotate';
      else if (h.corners.some(near)) mode = 'scale';
    }
    this.st = { t, im, mode, start: [rx, ry], c: [cx, cy], P: [1, 0, 0, 1, 0, 0] };
  },
  move(p) {
    const st = this.st;
    if (!st) return;
    const [rx, ry] = apply(st.im, p.x, p.y);
    const [cx, cy] = st.c, [sx, sy] = st.start;
    if (st.mode === 'move') st.P = translateM(rx - sx, ry - sy);
    else if (st.mode === 'scale') {
      const f = clamp(dist(rx, ry, cx, cy) / Math.max(1e-3, dist(sx, sy, cx, cy)), 0.02, 50);
      st.P = aboutPoint(scaleM(f), cx, cy);
    } else {
      const a = angleOf(rx - cx, ry - cy) - angleOf(sx - cx, sy - cy);
      st.P = aboutPoint(rotateM(a), cx, cy);
    }
    app.contentPreview = { ids: new Set(st.t.parts.map((q) => q.id)), m: st.P };
  },
  up() {
    const st = this.st;
    this.st = null;
    app.contentPreview = null;
    if (!st) return;
    const P = st.P;
    if (Math.abs(P[0] - 1) < 1e-6 && Math.abs(P[3] - 1) < 1e-6 && Math.abs(P[1]) < 1e-6 && Math.abs(P[4]) < 1e-3 && Math.abs(P[5]) < 1e-3) return;
    applyContentTransform(st.t, P);
  },
  cancel() { this.st = null; app.contentPreview = null; },
  overlay(ctx) {
    const t = this.target();
    if (!t) { this.handles = null; return; }
    const m = this.st ? mul(t.m, this.st.P) : t.m;
    this.handles = drawBoxHandles(ctx, m, t.bb, true);
  },
};

export function applyContentTransform(t, P) {
  checkpoint();
  if (t.whole) transformLayerGeometry(t.layer, P);
  else transformPartGeometry(t.parts[0], P);
  for (const part of t.parts) contentChanged(t.layer, part);
}

export function flipContent(horizontal = true) {
  const t = transform.target();
  if (!t) return;
  const cx = t.bb.x + t.bb.w / 2, cy = t.bb.y + t.bb.h / 2;
  applyContentTransform(t, aboutPoint(horizontal ? scaleM(-1, 1) : scaleM(1, -1), cx, cy));
}

export function centerContent() {
  const t = transform.target();
  if (!t) return;
  const [wx, wy] = apply(t.m, t.bb.x + t.bb.w / 2, t.bb.y + t.bb.h / 2);
  const im = inv(t.m);
  const [tx, ty] = apply(im, app.project.width / 2, app.project.height / 2);
  const [ox, oy] = apply(im, wx, wy);
  applyContentTransform(t, translateM(tx - ox, ty - oy));
}
