// Rendering: every part is rasterised once into a cached bitmap (in rest space) and then drawn with
// its animated world matrix. This keeps puppeteering smooth even with heavy drawings.
import { partBBox } from './model.js';
import { computeWorlds } from './scene.js';
import { drawMouth, mouthStateAt } from './mouth.js';
import { drawEyes } from './eyes.js';
import { drawBrows } from './brows.js';
import { mul, inv, apply, matScale, clamp } from './geom.js';

// ---------------- images ----------------
const images = new Map(); // assetId -> { img, ready }
let imageListener = null;
export const onImageLoaded = (fn) => { imageListener = fn; };

export function getImage(project, assetId) {
  let e = images.get(assetId);
  if (!e) {
    const a = project.assets[assetId];
    if (!a) return null;
    const img = new Image();
    e = { img, ready: false };
    img.onload = () => {
      e.ready = true;
      for (const [id, c] of caches) if (!c.ok) caches.delete(id);
      imageListener && imageListener(assetId);
    };
    img.src = a.data;
    images.set(assetId, e);
  }
  return e.ready ? e.img : null;
}

// ---------------- item drawing ----------------
export const pressureScale = (p) => 0.15 + 0.85 * Math.min(1, p * 1.5);

export function tracePath(ctx, pts, closed, smooth) {
  const n = pts.length / 2;
  if (n < 2) return;
  if (!smooth || n < 3) {
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 1; i < n; i++) ctx.lineTo(pts[i * 2], pts[i * 2 + 1]);
    if (closed) ctx.closePath();
    return;
  }
  if (closed) {
    ctx.moveTo((pts[n * 2 - 2] + pts[0]) / 2, (pts[n * 2 - 1] + pts[1]) / 2);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      ctx.quadraticCurveTo(pts[i * 2], pts[i * 2 + 1], (pts[i * 2] + pts[j * 2]) / 2, (pts[i * 2 + 1] + pts[j * 2 + 1]) / 2);
    }
    ctx.closePath();
  } else {
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 1; i < n - 1; i++) {
      const x = pts[i * 2], y = pts[i * 2 + 1];
      ctx.quadraticCurveTo(x, y, (x + pts[i * 2 + 2]) / 2, (y + pts[i * 2 + 3]) / 2);
    }
    ctx.lineTo(pts[n * 2 - 2], pts[n * 2 - 1]);
  }
}

function drawStroke(ctx, it, color) {
  const p = it.pts, n = p.length / 3;
  if (!n) return;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  const rad = (i) => Math.max(0.25, (it.w / 2) * (it.pr ? pressureScale(p[i * 3 + 2]) : 1));
  if (n === 1) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], rad(0), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (!it.pr) {
    ctx.lineWidth = it.w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    if (n === 2) ctx.lineTo(p[3], p[4]);
    else {
      for (let i = 1; i < n - 1; i++) {
        const x = p[i * 3], y = p[i * 3 + 1];
        ctx.quadraticCurveTo(x, y, (x + p[i * 3 + 3]) / 2, (y + p[i * 3 + 4]) / 2);
      }
      ctx.lineTo(p[(n - 1) * 3], p[(n - 1) * 3 + 1]);
    }
    ctx.stroke();
    return;
  }
  // Variable width: union of circles joined by tangent quads (all wound the same way -> nonzero union)
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], r = rad(i);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }
  for (let i = 0; i < n - 1; i++) {
    const ax = p[i * 3], ay = p[i * 3 + 1], bx = p[i * 3 + 3], by = p[i * 3 + 4];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    if (len < 1e-3) continue;
    const nx = -dy / len, ny = dx / len, r1 = rad(i), r2 = rad(i + 1);
    const q = [ax + nx * r1, ay + ny * r1, bx + nx * r2, by + ny * r2, bx - nx * r2, by - ny * r2, ax - nx * r1, ay - ny * r1];
    let area = 0;
    for (let k = 0; k < 4; k++) {
      const j = (k + 1) % 4;
      area += q[k * 2] * q[j * 2 + 1] - q[j * 2] * q[k * 2 + 1];
    }
    if (area >= 0) {
      ctx.moveTo(q[0], q[1]); ctx.lineTo(q[2], q[3]); ctx.lineTo(q[4], q[5]); ctx.lineTo(q[6], q[7]);
    } else {
      ctx.moveTo(q[6], q[7]); ctx.lineTo(q[4], q[5]); ctx.lineTo(q[2], q[3]); ctx.lineTo(q[0], q[1]);
    }
    ctx.closePath();
  }
  ctx.fill();
}

// Cubic Bézier path: 6 numbers per point [inX, inY, x, y, outX, outY].
export function traceBez(ctx, pts, closed) {
  const n = pts.length / 6;
  if (n < 1) return;
  ctx.moveTo(pts[2], pts[3]);
  const seg = (i, j) => ctx.bezierCurveTo(pts[i * 6 + 4], pts[i * 6 + 5], pts[j * 6], pts[j * 6 + 1], pts[j * 6 + 2], pts[j * 6 + 3]);
  for (let i = 0; i < n - 1; i++) seg(i, i + 1);
  if (closed && n > 1) {
    seg(n - 1, 0);
    ctx.closePath();
  }
}

function drawPath(ctx, it) {
  ctx.beginPath();
  if (it.bez) traceBez(ctx, it.pts, it.closed);
  else tracePath(ctx, it.pts, it.closed, it.smooth);
  if (it.erase) {
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';
    if (it.closed) ctx.fill();
    else { ctx.lineWidth = it.sw || 1; ctx.stroke(); }
    return;
  }
  if (it.fill && it.closed) {
    ctx.fillStyle = it.fill;
    ctx.fill();
  }
  if (it.stroke && it.sw > 0) {
    ctx.strokeStyle = it.stroke;
    ctx.lineWidth = it.sw;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }
}

// Returns false if something (an image) was not ready yet.
export function drawItem(ctx, it, project) {
  let ok = true;
  if (it.erase) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
  }
  if (it.type === 'stroke') drawStroke(ctx, it, it.erase ? '#000' : it.color);
  else if (it.type === 'path') drawPath(ctx, it);
  else if (it.type === 'image') {
    const img = getImage(project, it.asset);
    if (img) {
      ctx.save();
      if (it.m) ctx.transform(it.m[0], it.m[1], it.m[2], it.m[3], it.m[4], it.m[5]);
      ctx.drawImage(img, it.x, it.y, it.w, it.h);
      ctx.restore();
    } else ok = false;
  }
  if (it.erase) ctx.restore();
  return ok;
}

export function drawPartContent(ctx, project, part) {
  let ok = true;
  ctx.save();
  for (const clip of part.clips || []) {
    ctx.beginPath();
    tracePath(ctx, clip, true, false);
    ctx.clip();
  }
  for (const it of part.items) ok = drawItem(ctx, it, project) && ok;
  ctx.restore();
  return ok;
}

// ---------------- part caches ----------------
const caches = new Map(); // partId -> { v, q, ok, canvas, ctx, x, y, w, h, s }

function free(e) {
  if (e && e.canvas) { e.canvas.width = 0; e.canvas.height = 0; }
}
export function invalidatePart(id) {
  free(caches.get(id));
  caches.delete(id);
}
export function clearCaches() {
  for (const e of caches.values()) free(e);
  caches.clear();
}
// Drop caches of parts that no longer exist.
export function sweepCaches(project) {
  const live = new Set();
  for (const l of project.layers) for (const p of l.parts) live.add(p.id);
  for (const id of [...caches.keys()]) if (!live.has(id)) invalidatePart(id);
}

// `loose` accepts an existing cache of a different (but not much lower) quality to avoid thrashing.
export function getPartCache(project, part, q = 1, loose = false) {
  let e = caches.get(part.id);
  if (e && e.v === part.v && e.ok && (e.q === q || (loose && e.q >= q * 0.5))) return e;
  const bb = partBBox(part);
  if (!bb || bb.w < 0.5 || bb.h < 0.5) {
    if (e) invalidatePart(part.id);
    return null;
  }
  const s = Math.max(0.05, Math.min(q, 4096 / bb.w, 4096 / bb.h, Math.sqrt(6e6 / (bb.w * bb.h))));
  const cw = Math.max(1, Math.ceil(bb.w * s)), ch = Math.max(1, Math.ceil(bb.h * s));
  const canvas = (e && e.canvas) || document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(s, 0, 0, s, -bb.x * s, -bb.y * s);
  const ok = drawPartContent(ctx, project, part);
  e = { v: part.v, q, ok, canvas, ctx, x: bb.x, y: bb.y, w: cw / s, h: ch / s, s };
  caches.set(part.id, e);
  return e;
}

// Alpha (0-255) of a part's own pixels at a rest-space point.
export function partAlphaAt(project, part, rx, ry) {
  const c = getPartCache(project, part, 1, true);
  if (!c) return 0;
  const px = Math.floor((rx - c.x) * c.s), py = Math.floor((ry - c.y) * c.s);
  if (px < 0 || py < 0 || px >= c.canvas.width || py >= c.canvas.height) return 0;
  return c.ctx.getImageData(px, py, 1, 1).data[3];
}

// Returns a fast sampler (rx, ry) -> alpha for many lookups on the same part.
export function partAlphaSampler(project, part) {
  const c = getPartCache(project, part, 1, true);
  if (!c) return () => 0;
  const cw = c.canvas.width, ch = c.canvas.height;
  const d = c.ctx.getImageData(0, 0, cw, ch).data;
  return (rx, ry) => {
    const px = Math.floor((rx - c.x) * c.s), py = Math.floor((ry - c.y) * c.s);
    if (px < 0 || py < 0 || px >= cw || py >= ch) return 0;
    return d[(py * cw + px) * 4 + 3];
  };
}

// Returns a fast sampler (rx, ry) -> [r, g, b, a] of a part's own pixels.
export function partPixelSampler(project, part) {
  const c = getPartCache(project, part, 1, true);
  if (!c) return () => [0, 0, 0, 0];
  const cw = c.canvas.width, ch = c.canvas.height;
  const d = c.ctx.getImageData(0, 0, cw, ch).data;
  return (rx, ry) => {
    const px = Math.floor((rx - c.x) * c.s), py = Math.floor((ry - c.y) * c.s);
    if (px < 0 || py < 0 || px >= cw || py >= ch) return [0, 0, 0, 0];
    const i = (py * cw + px) * 4;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]];
  };
}

export function partColorAt(project, part, rx, ry) {
  const c = getPartCache(project, part, 1, true);
  if (!c) return null;
  const px = Math.floor((rx - c.x) * c.s), py = Math.floor((ry - c.y) * c.s);
  if (px < 0 || py < 0 || px >= c.canvas.width || py >= c.canvas.height) return null;
  const d = c.ctx.getImageData(px, py, 1, 1).data;
  if (d[3] < 128) return null;
  return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// Small alpha mask per cached part for fast, readback-free hit testing.
function alphaMask(c) {
  if (c.mask) return c.mask;
  const k = Math.min(1, 320 / Math.max(c.canvas.width, c.canvas.height));
  const mw = Math.max(1, Math.round(c.canvas.width * k)), mh = Math.max(1, Math.round(c.canvas.height * k));
  const mc = document.createElement('canvas');
  mc.width = mw;
  mc.height = mh;
  const mctx = mc.getContext('2d', { willReadFrequently: true });
  mctx.drawImage(c.canvas, 0, 0, mw, mh);
  const d = mctx.getImageData(0, 0, mw, mh).data;
  const a = new Uint8Array(mw * mh);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  mc.width = mc.height = 0;
  c.mask = { a, w: mw, h: mh, k: mw / c.w };
  return c.mask;
}

// Is the stage point (x, y) on the visible pixels of `part`? tol is in stage units.
export function hitPart(project, part, world, x, y, tol = 6, q = 1) {
  const c = getPartCache(project, part, q, true);
  if (!c) return false;
  const [rx, ry] = apply(inv(world), x, y);
  const t = tol / matScale(world);
  if (rx < c.x - t || ry < c.y - t || rx > c.x + c.w + t || ry > c.y + c.h + t) return false;
  const m = alphaMask(c);
  const px = Math.floor((rx - c.x) * m.k), py = Math.floor((ry - c.y) * m.k);
  const tp = Math.max(0, Math.round(t * m.k));
  const t2 = Math.max(1, tp * tp);
  for (let yy = Math.max(0, py - tp); yy <= Math.min(m.h - 1, py + tp); yy++) {
    for (let xx = Math.max(0, px - tp); xx <= Math.min(m.w - 1, px + tp); xx++) {
      const dx = xx - px, dy = yy - py;
      if (dx * dx + dy * dy <= t2 && m.a[yy * m.w + xx] > 24) return true;
    }
  }
  return false;
}

function hitPass(project, x, y, opts, tol) {
  for (let li = project.layers.length - 1; li >= 0; li--) {
    const layer = project.layers[li];
    if (!layer.visible || (opts.skipLocked && layer.locked)) continue;
    if (opts.layerId && layer.id !== opts.layerId) continue;
    const worlds = (opts.worlds && opts.worlds.get(layer.id)) ||
      computeWorlds(layer, opts.frame || 0, { rest: opts.rest, overrides: opts.overrides, fps: project.fps });
    for (let pi = layer.parts.length - 1; pi >= 0; pi--) {
      const part = layer.parts[pi];
      if (!part.visible) continue;
      if (hitPart(project, part, worlds.get(part.id), x, y, tol, opts.q || 1)) return { layer, part };
    }
  }
  return null;
}

// Topmost part under a stage point: exact hits win over near misses (so a finger on a hand
// grabs the hand, not the body drawn on top of it a few pixels away).
// opts: { worlds: Map(layerId->worlds), layerId, skipLocked, tol, frame, rest, overrides, q }
export function hitTest(project, x, y, opts = {}) {
  const tol = opts.tol || 6;
  return hitPass(project, x, y, opts, Math.min(tol, 1)) || hitPass(project, x, y, opts, tol);
}

// ---------------- scene ----------------
let scratch = null;
function scratchFor(canvas) {
  if (!scratch) scratch = document.createElement('canvas');
  if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
    scratch.width = canvas.width;
    scratch.height = canvas.height;
  }
  return scratch;
}

function drawLayer(ctx, project, layer, worlds, frame, o) {
  let mouthState = null;
  for (const part of layer.parts) {
    if (!part.visible) continue;
    let w = worlds.get(part.id);
    if (o.preview && o.preview.ids.has(part.id)) w = mul(w, o.preview.m);
    const m = mul(o.base, w);
    const c = getPartCache(project, part, o.q || 1, o.qLoose);
    if (c) {
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.drawImage(c.canvas, c.x, c.y, c.w, c.h);
    }
    if (part.eyes && part.eyes.list.length) {
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawEyes(ctx, part.eyes, w, { rest: o.rest, overrides: o.overrides, frame, time: frame / project.fps });
    }
    if (part.brows && part.brows.list.length) {
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawBrows(ctx, part.brows, part, { rest: o.rest, overrides: o.overrides, frame, project, drawItem });
    }
    if (part.mouth && !o.skipMouth) {
      if (!mouthState) {
        mouthState = o.mouthPreview ? { code: o.mouthPreview, level: 1 } : o.rest ? { code: 'X', level: 0 } : mouthStateAt(project, layer.id, frame);
      }
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawMouth(ctx, part.mouth, mouthState.code, mouthState.level, { partCache: c });
    }
  }
}

// o: { base: matrix (device px), rest, overrides, q, activeLayerId, dimOthers, onlyLayerIds:Set, skipMouth,
//      mouthPreview, preview: { ids:Set, m } (temporary rest-space transform while using the transform tool) }
// Returns Map(layerId -> worlds) for hit testing / overlays.
export function renderScene(ctx, project, frame, o) {
  const out = new Map();
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    if (o.onlyLayerIds && !o.onlyLayerIds.has(layer.id)) continue;
    const worlds = computeWorlds(layer, frame, { rest: o.rest, overrides: o.overrides, fps: project.fps });
    out.set(layer.id, worlds);
    let alpha = layer.opacity == null ? 1 : layer.opacity;
    if (o.dimOthers && o.activeLayerId && layer.id !== o.activeLayerId) alpha *= 0.3;
    if (o.alpha != null) alpha *= o.alpha;
    if (alpha <= 0.001) continue;
    if (alpha >= 0.999) {
      ctx.globalAlpha = 1;
      drawLayer(ctx, project, layer, worlds, frame, o);
    } else {
      const sc = scratchFor(ctx.canvas);
      const sctx = sc.getContext('2d');
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, sc.width, sc.height);
      drawLayer(sctx, project, layer, worlds, frame, o);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = alpha;
      ctx.drawImage(sc, 0, 0);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
  return out;
}

// Render a frame of the project into a canvas of any size (export, thumbnails).
export function renderFrameTo(canvas, project, frame, opts = {}) {
  const ctx = canvas.getContext('2d');
  const sx = canvas.width / (opts.srcW || project.width);
  const sy = canvas.height / (opts.srcH || project.height);
  const s = Math.min(sx, sy);
  const ox = opts.srcX || 0, oy = opts.srcY || 0;
  const base = [s, 0, 0, s, -ox * s + (canvas.width - (opts.srcW || project.width) * s) / 2, -oy * s + (canvas.height - (opts.srcH || project.height) * s) / 2];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!opts.transparent) {
    ctx.setTransform(base[0], 0, 0, base[3], base[4], base[5]);
    ctx.fillStyle = project.background;
    ctx.fillRect(0, 0, project.width, project.height);
  }
  renderScene(ctx, project, frame, {
    base,
    q: Math.min(3, Math.max(0.25, s * (opts.qBoost || 1))),
    rest: opts.rest,
    onlyLayerIds: opts.onlyLayerIds,
    overrides: opts.overrides,
    mouthPreview: opts.mouthPreview,
    qLoose: true,
  });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
