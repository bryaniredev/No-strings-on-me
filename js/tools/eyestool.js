// Eyes tool (Rig mode): tap the white of each eye. The app finds the eye opening, the pupil and
// the skin colour around it in the artwork, then takes over the eye so it can blink and look around.
// Tapping bare skin adds a ready-made eye instead (for characters drawn without eye whites).
import { app, emit, activeLayer, activePart, selectPart, changed } from '../app.js';
import { ed, worldsFor, requestRender, toScreen } from '../editor.js';
import { checkpoint } from '../history.js';
import { hitTest, drawPartContent, partColorAt } from '../render.js';
import { partBBox } from '../model.js';
import { apply, inv, matScale, offsetPoly, pointInPoly, clamp, transformPts } from '../geom.js';
import { createEyes, makeEye, eyeFromPoly } from '../eyes.js';
import { toast } from '../ui.js';

const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

function rasterize(project, part) {
  const bb = partBBox(part);
  if (!bb) return null;
  const k = Math.min(4, 720 / Math.max(bb.w, bb.h, 1));
  const W = Math.ceil(bb.w * k) + 4, H = Math.ceil(bb.h * k) + 4;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(k, 0, 0, k, 2 - bb.x * k, 2 - bb.y * k);
  drawPartContent(ctx, project, part);
  const d = ctx.getImageData(0, 0, W, H).data;
  c.width = c.height = 0;
  return {
    d, W, H, k,
    toRest: (X, Y) => [(X - 2) / k + bb.x, (Y - 2) / k + bb.y],
    toPx: (x, y) => [(x - bb.x) * k + 2, (y - bb.y) * k + 2],
  };
}

function convexHull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

// Find the eye whose white contains (or is next to) rest point (rx, ry). Returns null if there is none.
export function detectEye(project, part, rx, ry, searchRest = 8) {
  const R = rasterize(project, part);
  if (!R) return null;
  const { d, W, H, k } = R;
  const lum = (i) => (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
  const sat = (i) => {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return mx ? (mx - mn) / mx : 0;
  };
  const alpha = (i) => d[i * 4 + 3];
  const isWhite = (i) => alpha(i) >= 200 && lum(i) > 0.7 && sat(i) < 0.2;
  const isDark = (i) => alpha(i) >= 120 && lum(i) < 0.42;

  // 1. white pixels at or near the tap, nearest first
  const [sx, sy] = R.toPx(rx, ry).map(Math.round);
  const rad = Math.max(3, Math.round(searchRest * k));
  const cands = [];
  for (let y = Math.max(0, sy - rad); y <= Math.min(H - 1, sy + rad); y++) {
    for (let x = Math.max(0, sx - rad); x <= Math.min(W - 1, sx + rad); x++) {
      const dd = (x - sx) ** 2 + (y - sy) ** 2;
      if (dd <= rad * rad && isWhite(y * W + x)) cands.push([dd, y * W + x]);
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a[0] - b[0]);

  // 2. flood-fill the white of the eye. A tiny white blob (the shine dot on
  //    a pupil) is skipped and the next-nearest white region is tried.
  let opaque = 0;
  for (let i = 0; i < W * H; i++) if (alpha(i) >= 128) opaque++;
  const maxCount = Math.max(60, opaque * 0.12);
  const tried = new Uint8Array(W * H);
  const flood = (start) => {
    const r0 = d[start * 4], g0 = d[start * 4 + 1], b0 = d[start * 4 + 2];
    const close = (i) => {
      if (alpha(i) < 160 || lum(i) < 0.6) return false;
      const dr = d[i * 4] - r0, dg = d[i * 4 + 1] - g0, db = d[i * 4 + 2] - b0;
      return dr * dr + dg * dg + db * db < 60 * 60;
    };
    const mask = new Uint8Array(W * H);
    const stack = [start];
    mask[start] = 1; tried[start] = 1;
    let count = 0, bad = false;
    let minX = W, maxX = 0, minY = H, maxY = 0;
    while (stack.length) {
      const i = stack.pop();
      const x = i % W, y = (i / W) | 0;
      if (x <= 0 || y <= 0 || x >= W - 1 || y >= H - 1) { bad = true; break; } // leaks to the edge: not an eye
      count++;
      if (count > maxCount) { bad = true; break; } // far too big for an eye (a face or the background)
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (!mask[j] && close(j)) { mask[j] = 1; tried[j] = 1; stack.push(j); }
      }
    }
    if (bad) return { fatal: true };
    if (count < 12 || maxX - minX < 3 || maxY - minY < 3) return null;
    // the white's colour: the most common colour in the blob (not the
    // anti-aliased pixel the fill happened to start on)
    const hist = new Map();
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const key = ((d[i * 4] >> 3) << 10) | ((d[i * 4 + 1] >> 3) << 5) | (d[i * 4 + 2] >> 3);
      const e = hist.get(key);
      if (e) e.n++; else hist.set(key, { n: 1, i });
    }
    let top = null, topKey = 0;
    for (const [key, e] of hist) if (!top || e.n > top.n) { top = e; topKey = key; }
    // the most common exact colour inside that group
    let ti = top ? top.i : start;
    if (top) {
      const exact = new Map();
      let bestN = 0;
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const i = y * W + x;
        if (!mask[i] || (((d[i * 4] >> 3) << 10) | ((d[i * 4 + 1] >> 3) << 5) | (d[i * 4 + 2] >> 3)) !== topKey) continue;
        const c = (d[i * 4] << 16) | (d[i * 4 + 1] << 8) | d[i * 4 + 2];
        const n = (exact.get(c) || 0) + 1;
        exact.set(c, n);
        if (n > bestN) { bestN = n; ti = i; }
      }
    }
    return { mask, count, minX, maxX, minY, maxY, white: hex(d[ti * 4], d[ti * 4 + 1], d[ti * 4 + 2]) };
  };
  // collect the white blobs within reach; the biggest is the eye white
  // (smaller ones are shines or highlights)
  let region = null, attempts = 0;
  for (const [, i] of cands) {
    if (tried[i]) continue;
    const r = flood(i);
    if (r && r.fatal) {
      // the nearest white is a big area (face, background): not an eye. Further
      // whites are only tried after a smaller blob, e.g. a pupil's shine.
      if (attempts === 0) return null;
      continue;
    }
    attempts++;
    if (r && (!region || r.count > region.count)) region = r;
    if (attempts >= 8) break;
  }
  if (!region) return null;
  const { mask, minX, maxX, minY, maxY, white } = region;

  // 3. the eye opening: convex hull of the white (bridges a pupil that touches the outline)
  const corners = [];
  for (let y = minY; y <= maxY; y++) {
    let a = -1, b = -1;
    for (let x = minX; x <= maxX; x++) if (mask[y * W + x]) { if (a < 0) a = x; b = x; }
    if (a >= 0) corners.push([a, y], [a, y + 1], [b + 1, y], [b + 1, y + 1]);
  }
  const hull = convexHull(corners);
  let polyPx = [];
  for (const [x, y] of hull) polyPx.push(x, y);
  polyPx = offsetPoly(polyPx, 0.6);

  // 4. the pupil: dark pixels inside the opening that are not white (a little
  //    in from its edge, so the outline's anti-aliased rim doesn't count)
  let pn = 0, px = 0, py = 0, pr_ = 0, pg = 0, pb = 0;
  const inside = [];
  const innerPx = offsetPoly(polyPx, -2);
  for (let y = minY - 1; y <= maxY + 1; y++) {
    for (let x = minX - 1; x <= maxX + 1; x++) {
      const i = y * W + x;
      if (mask[i] || !pointInPoly(x + 0.5, y + 0.5, innerPx)) continue;
      inside.push(i);
      if (isDark(i)) {
        pn++; px += x + 0.5; py += y + 0.5;
        pr_ += d[i * 4]; pg += d[i * 4 + 1]; pb += d[i * 4 + 2];
      }
    }
  }
  const poly = [];
  for (let i = 0; i < polyPx.length; i += 2) poly.push(...R.toRest(polyPx[i], polyPx[i + 1]));
  const extra = { white };
  if (pn >= 3) {
    const [cx, cy] = R.toRest(px / pn, py / pn);
    const pr = Math.sqrt(pn / Math.PI) / k;
    extra.px = cx; extra.py = cy; extra.pr = pr;
    extra.pupil = hex(pr_ / pn, pg / pn, pb / pn);
    // a light spot inside the pupil = a shine
    // (well inside the pupil, so its anti-aliased rim doesn't count)
    const pcx = px / pn, pcy = py / pn, prPx = Math.sqrt(pn / Math.PI);
    let light = 0;
    for (const i of inside) {
      if (!isDark(i) && lum(i) > 0.75 && Math.hypot((i % W) + 0.5 - pcx, ((i / W) | 0) + 0.5 - pcy) < prPx * 0.8) light++;
    }
    extra.shine = light >= Math.max(2, pn * 0.03);
  }

  // 5. outline (lash) and skin (eyelid) colours: walk outwards from the opening
  const ecx = (minX + maxX + 1) / 2, ecy = (minY + maxY + 1) / 2;
  const skins = new Map(), lashes = [];
  const widths = [];
  for (let a = 0; a < 24; a++) {
    const th = (a / 24) * Math.PI * 2, dx = Math.cos(th), dy = Math.sin(th);
    let t = 0, x = ecx, y = ecy;
    while (t < W + H) { // leave the opening
      x = ecx + dx * t; y = ecy + dy * t;
      if (!pointInPoly(x, y, polyPx)) break;
      t += 0.5;
    }
    let darkRun = 0, skin = null;
    for (let s = 0; s < 40 * k + 8; s += 0.5) {
      const X = Math.round(ecx + dx * (t + s)), Y = Math.round(ecy + dy * (t + s));
      if (X < 0 || Y < 0 || X >= W || Y >= H) break;
      const i = Y * W + X;
      if (alpha(i) < 128) break;
      if (isDark(i)) { darkRun += 0.5; lashes.push(i); continue; }
      if (darkRun > 0 || s > 2) { skin = i; break; }
    }
    if (darkRun) widths.push(darkRun / k);
    if (skin != null) {
      const key = ((d[skin * 4] >> 3) << 10) | ((d[skin * 4 + 1] >> 3) << 5) | (d[skin * 4 + 2] >> 3);
      const e = skins.get(key) || { n: 0, i: skin };
      e.n++;
      skins.set(key, e);
    }
  }
  let lid = null, lash = null;
  if (skins.size) {
    const top = [...skins.values()].sort((a, b) => b.n - a.n)[0].i;
    lid = hex(d[top * 4], d[top * 4 + 1], d[top * 4 + 2]);
  }
  if (lashes.length) {
    let r = 0, g = 0, b = 0;
    for (const i of lashes) { r += d[i * 4]; g += d[i * 4 + 1]; b += d[i * 4 + 2]; }
    lash = hex(r / lashes.length, g / lashes.length, b / lashes.length);
  }
  if (widths.length) {
    widths.sort((a, b) => a - b);
    extra.lw = clamp(widths[widths.length >> 1], 1, 12);
  }
  return { eye: eyeFromPoly(poly, extra), lid, lash };
}

function eyeAt(part, rx, ry, slack = 0) {
  if (!part || !part.eyes) return -1;
  return part.eyes.list.findIndex((e) => pointInPoly(rx, ry, e.poly) ||
    (slack > 0 && Math.hypot((rx - e.cx) / (e.rx + slack), (ry - e.cy) / (e.ry + slack)) <= 1));
}

function moveEye(e, dx, dy) {
  e.poly = e.poly.map((v, i) => v + (i % 2 ? dy : dx));
  e.cx += dx; e.cy += dy; e.px += dx; e.py += dy;
}

function scaleEye(e, f) {
  const m = [f, 0, 0, f, e.cx * (1 - f), e.cy * (1 - f)];
  e.poly = transformPts(m, e.poly, 2);
  e.px = e.cx + (e.px - e.cx) * f; e.py = e.cy + (e.py - e.cy) * f;
  e.rx *= f; e.ry *= f; e.pr *= f; e.lw *= f;
}

export const eyesTool = {
  id: 'eyes', name: 'Eyes (blink & look)', icon: 'eyes', key: 'e', fingerAlways: true,
  sel: null, // { partId, idx }
  drag: null,

  selected() {
    const layer = activeLayer();
    if (!this.sel || !layer) return null;
    const part = layer.parts.find((q) => q.id === this.sel.partId);
    if (!part || !part.eyes || !part.eyes.list[this.sel.idx]) return null;
    return { layer, part, eye: part.eyes.list[this.sel.idx] };
  },

  removeSelected() {
    const s = this.selected();
    if (!s) return;
    checkpoint();
    s.part.eyes.list.splice(this.sel.idx, 1);
    if (!s.part.eyes.list.length) s.part.eyes = null;
    this.sel = null;
    changed('eyes');
    emit('parts');
    emit('eyes');
    requestRender();
  },

  down(p) {
    const layer = activeLayer();
    if (!layer) { toast('Add a character first.'); return; }
    if (layer.locked) { toast(`"${layer.name}" is locked.`); return; }
    const worlds = worldsFor(layer);
    const slackPx = p.type === 'touch' ? 10 : 5;
    // an existing eye: select it (ready-made eyes can also be dragged and resized)
    const order = [activePart(), ...[...layer.parts].reverse()].filter((q, i, a) => q && a.indexOf(q) === i);
    for (const part of order) {
      if (!part.eyes) continue;
      const w = worlds.get(part.id);
      if (!w) continue;
      const [rx, ry] = apply(inv(w), p.x, p.y);
      const idx = eyeAt(part, rx, ry, slackPx / (ed.view.zoom * matScale(w)));
      if (idx < 0) continue;
      if (app.activePartId !== part.id) selectPart(layer.id, part.id);
      this.sel = { partId: part.id, idx };
      const e = part.eyes.list[idx];
      if (e.kind === 'made') {
        const onEdge = Math.abs(Math.hypot((rx - e.cx) / e.rx, (ry - e.cy) / e.ry) - 1) < 0.35;
        checkpoint();
        this.drag = { part, w, e, mode: onEdge ? 'resize' : 'move', last: [rx, ry], r0: Math.hypot(rx - e.cx, ry - e.cy) || 1 };
      }
      emit('eyes');
      requestRender();
      return;
    }
    // a new eye on the part under the finger
    const tol = (p.type === 'touch' ? 14 : 6) / ed.view.zoom;
    const hit = hitTest(app.project, p.x, p.y, { worlds: ed.worlds, layerId: layer.id, skipLocked: true, tol, q: ed.q, rest: true });
    if (!hit) { toast('Tap the white of the character’s eye.'); return; }
    const part = hit.part;
    if (app.activePartId !== part.id) selectPart(layer.id, part.id);
    const w = worlds.get(part.id);
    const [rx, ry] = apply(inv(w), p.x, p.y);
    const search = (p.type === 'touch' ? 16 : 9) / (ed.view.zoom * matScale(w));
    const found = detectEye(app.project, part, rx, ry, search);
    checkpoint();
    const fresh = !part.eyes;
    if (fresh) part.eyes = createEyes();
    let eye;
    if (found) {
      eye = found.eye;
      if (fresh || !part.eyes.list.length) {
        if (found.lid) part.eyes.lid = found.lid;
        if (found.lash) part.eyes.lash = found.lash;
      }
    } else {
      const bb = partBBox(part);
      const r = clamp(bb ? Math.min(bb.w, bb.h) * 0.09 : 20, 5, 120);
      eye = makeEye(rx, ry, r);
      if (fresh || !part.eyes.list.length) {
        const skin = partColorAt(app.project, part, rx, ry);
        if (skin) part.eyes.lid = skin;
      }
      this.drag = { part, w, e: eye, mode: 'move', last: [rx, ry], r0: 1 };
    }
    // tapping the same eye again re-detects it instead of adding a second one
    const dup = part.eyes.list.findIndex((o) => Math.hypot(o.cx - eye.cx, o.cy - eye.cy) < Math.min(o.rx, eye.rx) * 0.6);
    if (dup >= 0) part.eyes.list[dup] = eye;
    else part.eyes.list.push(eye);
    this.sel = { partId: part.id, idx: dup >= 0 ? dup : part.eyes.list.length - 1 };
    changed('eyes');
    emit('parts');
    emit('eyes');
    requestRender();
    const n = part.eyes.list.length;
    if (found) {
      toast(n === 1 ? 'Eye found! Now tap the other eye.' : 'Eyes ready: they blink on their own. In Animate mode, drag the ◎ between them to make them look around.', 4500);
    } else {
      toast('No eye white there, so a new eye was added. Drag it into place, drag its edge to resize.', 4500);
    }
  },

  move(p) {
    const d = this.drag;
    if (!d) return;
    const [rx, ry] = apply(inv(d.w), p.x, p.y);
    if (d.mode === 'move') {
      moveEye(d.e, rx - d.last[0], ry - d.last[1]);
      d.last = [rx, ry];
    } else {
      const r = Math.hypot(rx - d.e.cx, ry - d.e.cy);
      const f = clamp(r / d.r0, 0.5, 2);
      if (d.e.rx * f > 2) { scaleEye(d.e, f); d.r0 = r || d.r0; }
    }
    requestRender();
  },

  up() {
    if (!this.drag) return;
    this.drag = null;
    changed('eyes');
    emit('parts');
  },

  cancel() { this.drag = null; },

  overlay(ctx) {
    const layer = activeLayer();
    if (!layer || !layer.visible) return;
    const worlds = ed.worlds.get(layer.id);
    if (!worlds) return;
    const dpr = ed.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const part of layer.parts) {
      if (!part.eyes || !worlds.get(part.id)) continue;
      const w = worlds.get(part.id);
      part.eyes.list.forEach((e, i) => {
        const sel = this.sel && this.sel.partId === part.id && this.sel.idx === i;
        ctx.beginPath();
        for (let j = 0; j < e.poly.length; j += 2) {
          const [sx, sy] = apply(w, e.poly[j], e.poly[j + 1]);
          const [x, y] = toScreen(sx, sy);
          if (j) ctx.lineTo(x * dpr, y * dpr); else ctx.moveTo(x * dpr, y * dpr);
        }
        ctx.closePath();
        ctx.setLineDash(sel ? [] : [5 * dpr, 4 * dpr]);
        ctx.strokeStyle = sel ? '#ff8a3d' : '#4cc3ff';
        ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr;
        ctx.stroke();
        ctx.setLineDash([]);
        if (sel && e.kind === 'made') {
          const [hx, hy] = toScreen(...apply(w, e.cx + e.rx, e.cy));
          ctx.beginPath();
          ctx.arc(hx * dpr, hy * dpr, 7 * dpr, 0, Math.PI * 2);
          ctx.fillStyle = '#fff';
          ctx.fill();
          ctx.strokeStyle = '#ff8a3d';
          ctx.stroke();
        }
      });
    }
  },
};
