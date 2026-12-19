// Rigging tools: select parts, cut limbs out of a drawing/photo, place joints (pivots) and mouths.
import { app, emit, activeLayer, activePart, selectPart, changed } from '../app.js';
import {
  ed, worldsFor, requestRender, mouthCorners, pivotScreen, toScreen,
} from '../editor.js';
import { checkpoint, discardCheckpoint } from '../history.js';
import { hitTest, partAlphaSampler, partColorAt } from '../render.js';
import {
  apply, inv, simplifyPts, polyArea, ellipsePts, rectPts, ptsBBox, bboxIntersect, offsetPoly,
  polyCentroid, pointInPoly, transformPts, dist, clamp,
} from '../geom.js';
import {
  createPart, partBBox, itemBBox, deepClone, findPart, touchPart,
} from '../model.js';
import { createMouth } from '../mouth.js';
import { createEyes } from '../eyes.js';
import { createBrows } from '../brows.js';
import { h, toast } from '../ui.js';

const touchTol = (p) => (p.type === 'touch' ? 14 : 6) / ed.view.zoom;

function pickPart(p, { anyLayer = true } = {}) {
  const opts = { worlds: ed.worlds, skipLocked: true, tol: touchTol(p), q: ed.q, rest: true };
  const layer = activeLayer();
  let hit = layer ? hitTest(app.project, p.x, p.y, { ...opts, layerId: layer.id }) : null;
  if (!hit && anyLayer) hit = hitTest(app.project, p.x, p.y, opts);
  return hit;
}

// ---------------- select ----------------
export const select = {
  id: 'select', name: 'Select part', icon: 'select', key: 'v', fingerAlways: true,
  down(p) {
    const hit = pickPart(p);
    if (hit) selectPart(hit.layer.id, hit.part.id);
  },
};

// ---------------- cut ----------------
function drawMarquee(ctx, pts, closed) {
  if (pts.length < 4) return;
  const d = ed.dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y] = toScreen(pts[i], pts[i + 1]);
    if (i === 0) ctx.moveTo(x * d, y * d);
    else ctx.lineTo(x * d, y * d);
  }
  if (closed) ctx.closePath();
  ctx.fillStyle = 'rgba(255,138,61,0.12)';
  ctx.fill();
  ctx.lineWidth = 2 * d;
  ctx.strokeStyle = '#000';
  ctx.stroke();
  ctx.setLineDash([6 * d, 5 * d]);
  ctx.lineDashOffset = -(performance.now() / 40) % 22;
  ctx.strokeStyle = '#ff8a3d';
  ctx.stroke();
  ctx.setLineDash([]);
}

export const cut = {
  id: 'cut', name: 'Cut out a part', icon: 'cut', key: 'c', coalesce: true,
  pts: null,
  down(p) {
    this.a = [p.x, p.y];
    this.b = [p.x, p.y];
    this.pts = [p.x, p.y];
  },
  move(p) {
    if (!this.pts) return;
    this.b = [p.x, p.y];
    const n = this.pts.length;
    if (dist(this.pts[n - 2], this.pts[n - 1], p.x, p.y) * ed.view.zoom > 2) this.pts.push(p.x, p.y);
  },
  poly() {
    const shape = app.settings.cutShape;
    const [ax, ay] = this.a, [bx, by] = this.b;
    if (shape === 'ellipse') return ellipsePts((ax + bx) / 2, (ay + by) / 2, Math.abs(bx - ax) / 2, Math.abs(by - ay) / 2, 64);
    if (shape === 'rect') return rectPts(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
    return this.pts;
  },
  up() {
    if (!this.pts) return;
    let poly = this.poly();
    this.pts = null;
    if (app.settings.cutShape === 'free') poly = simplifyPts(poly, 1.2 / ed.view.zoom, 2);
    if (poly.length < 6 || Math.abs(polyArea(poly)) * ed.view.zoom * ed.view.zoom < 150) return;
    performCut(poly);
  },
  cancel() { this.pts = null; },
  overlay(ctx) {
    if (this.pts) {
      drawMarquee(ctx, this.poly(), app.settings.cutShape !== 'free' || true);
      requestRender(); // animate the marching ants
    }
  },
};

function densify(poly, step) {
  const out = [];
  const n = poly.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = poly[i * 2], ay = poly[i * 2 + 1], bx = poly[j * 2], by = poly[j * 2 + 1];
    const steps = Math.max(1, Math.ceil(dist(ax, ay, bx, by) / step));
    for (let k = 0; k < steps; k++) out.push([ax + ((bx - ax) * k) / steps, ay + ((by - ay) * k) / steps]);
  }
  return out;
}

// The joint is where the lasso crosses the rest of the drawing (e.g. the shoulder for an arm).
function guessPivot(src, lasso) {
  const sample = partAlphaSampler(app.project, src);
  const bb = ptsBBox(lasso);
  const pts = densify(lasso, Math.max(1.5, Math.max(bb.w, bb.h) / 150));
  const on = pts.map(([x, y]) => sample(x, y) > 60);
  const [cx, cy] = polyCentroid(lasso);
  if (!on.some(Boolean) || on.every(Boolean)) return { x: cx, y: cy };
  // longest circular run of samples that lie on the drawing
  const n = on.length;
  let start = on.findIndex((v) => !v);
  let best = null, cur = null;
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    if (on[i]) {
      if (!cur) cur = { from: i, len: 0 };
      cur.len++;
    } else if (cur) {
      if (!best || cur.len > best.len) best = cur;
      cur = null;
    }
  }
  if (cur && (!best || cur.len > best.len)) best = cur;
  let sx = 0, sy = 0;
  for (let k = 0; k < best.len; k++) {
    const [x, y] = pts[(best.from + k) % n];
    sx += x; sy += y;
  }
  const jx = sx / best.len, jy = sy / best.len;
  // nudge slightly into the cut piece
  return { x: jx + (cx - jx) * 0.12, y: jy + (cy - jy) * 0.12 };
}

export function performCut(polyStage) {
  const p = app.project;
  const layer = activeLayer();
  if (!layer) { toast('Select a layer to cut parts from.'); return; }
  if (layer.locked) { toast(`"${layer.name}" is locked.`); return; }
  const worlds = worldsFor(layer);
  const restPoly = (part) => transformPts(inv(worlds.get(part.id)), polyStage, 2);

  let src = activePart();
  const overlaps = (part) => {
    const bb = partBBox(part);
    return bb && part.visible && bboxIntersect(bb, ptsBBox(restPoly(part)));
  };
  if (!src || !overlaps(src)) {
    // fall back to the topmost part under the middle of the lasso
    const [cx, cy] = polyCentroid(polyStage);
    const hit = hitTest(p, cx, cy, { worlds: ed.worlds, layerId: layer.id, tol: 2, q: ed.q, rest: true });
    src = hit ? hit.part : [...layer.parts].reverse().find(overlaps);
  }
  if (!src) { toast('Nothing to cut there. Draw around part of the selected layer.'); return; }

  const lasso = restPoly(src).map((v) => Math.round(v * 100) / 100);
  const lb = ptsBBox(lasso);
  checkpoint();
  const isWheel = app.settings.cutShape === 'ellipse';
  const np = createPart(nextPartName(layer, isWheel ? 'Wheel' : 'Part'), src.id);
  np.items = deepClone(src.items.filter((it) => bboxIntersect(itemBBox(it), lb)));
  if (!np.items.some((it) => !it.erase)) {
    discardCheckpoint();
    toast('That area has nothing drawn in it.');
    return;
  }
  np.clips = (src.clips || []).map((c) => c.slice()).concat([offsetPoly(lasso, 1.2)]);
  np.pivot = isWheel ? { x: lb.x + lb.w / 2, y: lb.y + lb.h / 2 } : guessPivot(src, lasso);
  np.pivotSet = true;
  if (isWheel) np.spin = { mode: 'roll', speed: 1 };

  if (app.settings.cutErase) {
    src.items.push({ type: 'path', pts: lasso, closed: true, smooth: false, erase: true, cutId: np.id });
    touchPart(src);
  }
  // children whose joint sits inside the cut piece now hang from it
  for (const q of layer.parts) {
    if (q.parentId === src.id && pointInPoly(q.pivot.x, q.pivot.y, lasso)) q.parentId = np.id;
  }
  if (src.eyes && src.eyes.list.some((e) => pointInPoly(e.cx, e.cy, lasso))) {
    const inCut = (e) => pointInPoly(e.cx, e.cy, lasso);
    const staying = src.eyes.list.filter((e) => !inCut(e));
    if (!staying.length) {
      np.eyes = src.eyes;
      src.eyes = null;
    } else {
      // some eyes go with the new part: same look and same blink timing, so they stay in step
      np.eyes = { ...JSON.parse(JSON.stringify(src.eyes)), id: createEyes().id, list: src.eyes.list.filter(inCut) };
      src.eyes.list = staying;
    }
  }
  if (src.brows && src.brows.list.some((b) => pointInPoly(b.cx, b.cy, lasso))) {
    const inCut = (b) => pointInPoly(b.cx, b.cy, lasso);
    const staying = src.brows.list.filter((b) => !inCut(b));
    if (!staying.length) {
      np.brows = src.brows;
      src.brows = null;
    } else {
      // the brows that go keep the same expression track, so both still move together
      np.brows = { ...JSON.parse(JSON.stringify(src.brows)), id: createBrows().id, list: src.brows.list.filter(inCut) };
      src.brows.list = staying;
    }
  }
  if (src.mouth && pointInPoly(src.mouth.x, src.mouth.y, lasso)) {
    np.mouth = src.mouth;
    src.mouth = null;
  }
  const idx = layer.parts.indexOf(src);
  layer.parts.splice(idx + 1, 0, np);
  selectPart(layer.id, np.id);
  changed('content');
  emit('parts');
  requestRender();
  showNameChips(np);
}

export function nextPartName(layer, base) {
  const names = new Set(layer.parts.map((q) => q.name));
  if (!names.has(base) && base !== 'Part') return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

// Quick naming after a cut (big touch-friendly chips).
const NAME_CHIPS = ['Head', 'Body', 'Arm L', 'Arm R', 'Forearm L', 'Forearm R', 'Hand L', 'Hand R',
  'Leg L', 'Leg R', 'Foot L', 'Foot R', 'Eye L', 'Eye R', 'Hat', 'Hair', 'Tail', 'Wheel', 'Door', 'Jaw'];

let chipsEl = null;
export function closeNameChips() { if (chipsEl) { chipsEl.remove(); chipsEl = null; } }
export function showNameChips(part) {
  closeNameChips();
  const wrap = document.getElementById('stage-wrap');
  const input = h('input', { type: 'text', class: 'text-input', placeholder: 'Custom name', value: '' });
  const finish = (name) => {
    const layer = activeLayer();
    const target = findPart(layer, part.id);
    if (target && name) {
      target.name = name;
      if (name === 'Wheel' && !target.spin) makeWheel(target, false);
      changed('parts');
      emit('parts');
    }
    closeNameChips();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value.trim()); });
  chipsEl = h('div', { class: 'name-chips' },
    h('div', { class: 'name-chips-head' }, h('b', null, 'Name this part'), h('button', { class: 'btn small', onclick: () => closeNameChips() }, 'Skip')),
    h('div', { class: 'chips' }, NAME_CHIPS.map((n) => h('button', { class: 'chip', onclick: () => finish(n) }, n))),
    h('div', { class: 'row' }, input, h('button', { class: 'btn small primary', onclick: () => finish(input.value.trim()) }, 'OK')));
  wrap.append(chipsEl);
}

export function makeWheel(part, withCheckpoint = true) {
  if (withCheckpoint) checkpoint();
  const bb = partBBox(part);
  if (bb) part.pivot = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
  part.pivotSet = true;
  part.spin = { mode: 'roll', speed: 1 };
  changed('parts');
  emit('parts');
  requestRender();
}

// ---------------- pivot (joint) ----------------
export const pivot = {
  id: 'pivot', name: 'Move joint', icon: 'pivot', key: 'p', fingerAlways: true,
  drag: null,
  down(p) {
    const layer = activeLayer();
    if (!layer || layer.locked) return;
    const worlds = ed.worlds.get(layer.id) || worldsFor(layer);
    const lim = p.type === 'touch' ? 30 : 18;
    let best = null, bd = Infinity;
    for (const part of layer.parts) {
      if (!part.visible || !partBBox(part)) continue;
      const [x, y] = pivotScreen(part, worlds.get(part.id));
      let dd = Math.hypot(x / ed.dpr - p.sx, y / ed.dpr - p.sy);
      if (part.id === app.activePartId) dd -= 6; // prefer the selected one
      if (dd < lim && dd < bd) { bd = dd; best = part; }
    }
    let part = best;
    let jump = false;
    if (!part) {
      const hit = pickPart(p, { anyLayer: false });
      part = hit ? hit.part : activePart();
      jump = true;
    }
    if (!part) return;
    checkpoint();
    selectPart(layer.id, part.id);
    const world = worlds.get(part.id);
    const [rx, ry] = apply(inv(world), p.x, p.y);
    this.drag = { layer, part, world, off: jump ? [0, 0] : [part.pivot.x - rx, part.pivot.y - ry] };
    if (jump) this.move(p);
  },
  move(p) {
    const d = this.drag;
    if (!d) return;
    const [rx, ry] = apply(inv(d.world), p.x, p.y);
    d.part.pivot = { x: rx + d.off[0], y: ry + d.off[1] };
    d.part.pivotSet = true;
  },
  up() {
    if (!this.drag) return;
    this.drag = null;
    changed('pivot');
    emit('parts');
  },
  cancel() { this.drag = null; },
};

export function centerPivot(part) {
  const bb = partBBox(part);
  if (!bb) return;
  checkpoint();
  part.pivot = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
  part.pivotSet = true;
  changed('pivot');
  emit('parts');
  requestRender();
}

// ---------------- mouth placement ----------------
export const mouth = {
  id: 'mouth', name: 'Place mouth', icon: 'mouth', key: 'm', fingerAlways: true,
  drag: null,
  down(p) {
    const layer = activeLayer();
    if (!layer || layer.locked) return;
    const worlds = ed.worlds.get(layer.id) || worldsFor(layer);
    let part = activePart();
    const lim = p.type === 'touch' ? 26 : 16;
    if (part && part.mouth) {
      const world = worlds.get(part.id);
      const { corners } = mouthCorners(part, world);
      const ci = corners.findIndex(([x, y]) => Math.hypot(x / ed.dpr - p.sx, y / ed.dpr - p.sy) < lim);
      const [rx, ry] = apply(inv(world), p.x, p.y);
      const m = part.mouth;
      const r = (-(m.rot || 0) * Math.PI) / 180;
      const lx = (rx - m.x) * Math.cos(r) - (ry - m.y) * Math.sin(r);
      const ly = (rx - m.x) * Math.sin(r) + (ry - m.y) * Math.cos(r);
      if (ci >= 0 || (Math.abs(lx) <= m.w / 2 + 4 / ed.view.zoom && Math.abs(ly) <= m.h / 2 + 4 / ed.view.zoom)) {
        checkpoint();
        this.drag = { part, world, mode: ci >= 0 ? 'resize' : 'move', off: [m.x - rx, m.y - ry] };
        return;
      }
    }
    const hit = pickPart(p, { anyLayer: false });
    if (!hit) { toast('Tap on the character’s head to put a mouth there.'); return; }
    part = hit.part;
    selectPart(layer.id, part.id);
    const world = worlds.get(part.id);
    const [rx, ry] = apply(inv(world), p.x, p.y);
    checkpoint();
    if (!part.mouth) {
      const bb = partBBox(part);
      const w = clamp(bb ? bb.w * 0.3 : 60, 16, 400);
      part.mouth = createMouth(rx, ry, w);
      const skin = partColorAt(app.project, part, rx - w * 0.8, ry);
      if (skin) { part.mouth.patch = skin; part.mouth.patchOn = true; }
      emit('parts');
    }
    this.drag = { part, world, mode: 'move', off: [part.mouth.x - rx, part.mouth.y - ry] };
    this.move(p);
  },
  move(p) {
    const d = this.drag;
    if (!d) return;
    const m = d.part.mouth;
    const [rx, ry] = apply(inv(d.world), p.x, p.y);
    if (d.mode === 'move') {
      m.x = rx + d.off[0];
      m.y = ry + d.off[1];
    } else {
      const r = (-(m.rot || 0) * Math.PI) / 180;
      const lx = (rx - m.x) * Math.cos(r) - (ry - m.y) * Math.sin(r);
      const ly = (rx - m.x) * Math.sin(r) + (ry - m.y) * Math.cos(r);
      m.w = Math.max(8, Math.abs(lx) * 2);
      m.h = Math.max(6, Math.abs(ly) * 2);
    }
  },
  up() {
    if (!this.drag) return;
    this.drag = null;
    changed('mouth');
    emit('parts');
  },
  cancel() { this.drag = null; },
};
