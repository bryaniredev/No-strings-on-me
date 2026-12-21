// Eyebrows: never move by themselves. Both brows of a character move together, raised or lowered
// and furrowed (angry) or worried, from one control in Animate mode.
//
// part.brows = {
//   id,                              // key-track id (brow keys show on the timeline)
//   list: [brow, ...],               // usually two
//   color, weight,                   // colour and thickness (fraction of the length) of ready-made brows
//   keys: [{ f, lift, furrow, e }],  // lift -1 (down) .. 1 (up); furrow -1 (worried) .. 1 (angry)
// }
// brow = { kind: 'made' | 'drawn', cx, cy, len, ang, arch, h, items? }
//   'made'  brows are drawn by the app: a tapered arc of length len, tilted ang degrees, arch 0..0.4.
//   'drawn' brows are the character's own strokes, taken out of the part's artwork so they can move
//           (items). h is the height of their box. Removing the brow puts the strokes back.
import { mul, apply, applyVec, rotateM, translateM, aboutPoint, ptsBBox, bboxUnion, clamp, lerp, DEG } from './geom.js';
import { ease } from './anim.js';

const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const NEUTRAL = Object.freeze({ lift: 0, furrow: 0 });
const MAX_TILT = 20; // degrees a brow turns when fully furrowed

export function createBrows() {
  return { id: uid('B'), list: [], color: '#2a1d17', weight: 0.16, keys: [] };
}

export function normalizeBrows(b) {
  if (!b.id) b.id = uid('B');
  b.list = b.list || [];
  b.keys = b.keys || [];
  b.color = b.color || '#2a1d17';
  if (b.weight == null) b.weight = 0.16;
  for (const w of b.list) {
    if (w.kind === 'drawn') { w.items = w.items || []; refreshDrawnBrow(w); }
    if (w.ang == null) w.ang = 0;
    if (w.arch == null) w.arch = w.kind === 'made' ? 0.16 : 0;
  }
  return b;
}

export function makeBrow(cx, cy, len, ang = 0) {
  return { kind: 'made', cx, cy, len, ang, arch: 0.16, h: 0 };
}

function itemsBBox(items) {
  let bb = null;
  for (const it of items) {
    if (it.type === 'stroke') bb = bboxUnion(bb, ptsBBox(it.pts, 3, (it.w || 1) / 2));
    else if (it.type === 'path') bb = bboxUnion(bb, ptsBBox(it.pts, 2, (it.stroke ? it.sw || 0 : 0) / 2));
  }
  return bb;
}

export function refreshDrawnBrow(b) {
  const bb = itemsBBox(b.items);
  if (!bb) return b;
  b.cx = bb.x + bb.w / 2;
  b.cy = bb.y + bb.h / 2;
  b.len = Math.max(4, bb.w);
  b.h = Math.max(2, bb.h);
  return b;
}

export function browFromItems(items) {
  return refreshDrawnBrow({ kind: 'drawn', items, cx: 0, cy: 0, len: 4, h: 2, ang: 0, arch: 0 });
}

// Is this item shaped like an eyebrow (a smallish, wide mark that isn't a picture)?
export function browLike(it, partBB) {
  if (it.erase || (it.type !== 'stroke' && it.type !== 'path')) return false;
  const bb = itemsBBox([it]);
  if (!bb) return false;
  const big = partBB ? Math.max(partBB.w, partBB.h) : Infinity;
  return Math.max(bb.w, bb.h) < big * 0.45 && bb.w >= bb.h * 1.25;
}

export function itemBox(it) { return itemsBBox([it]); }

// transformItem comes from model.js (passed in to keep the modules independent)
export function transformBrows(brows, m, transformItem) {
  const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  for (const b of brows.list) {
    if (b.kind === 'drawn') {
      for (const it of b.items) transformItem(it, m);
      refreshDrawnBrow(b);
    } else {
      [b.cx, b.cy] = apply(m, b.cx, b.cy);
      b.len *= s;
      const [dx, dy] = applyVec(m, Math.cos(b.ang * DEG), Math.sin(b.ang * DEG));
      let a = Math.atan2(dy, dx) / DEG;
      // a brow has no direction: keep it pointing left-to-right so its arch stays on top
      if (a > 90) a -= 180;
      if (a < -90) a += 180;
      b.ang = a;
    }
  }
}

export function moveBrow(b, dx, dy) {
  b.cx += dx;
  b.cy += dy;
  if (b.kind === 'drawn') {
    for (const it of b.items) {
      const stride = it.type === 'stroke' ? 3 : 2;
      it.pts = it.pts.map((v, i) => (i % stride === 0 ? v + dx : i % stride === 1 ? v + dy : v));
    }
  }
}

// The two ends of a ready-made brow (rest space).
export function browEnds(b) {
  const c = Math.cos(b.ang * DEG) * b.len / 2, s = Math.sin(b.ang * DEG) * b.len / 2;
  return [[b.cx - c, b.cy - s], [b.cx + c, b.cy + s]];
}

// Is rest point (x, y) on brow b? slack in rest units.
export function onBrow(brows, b, x, y, slack = 0) {
  const a = -b.ang * DEG, dx = x - b.cx, dy = y - b.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
  const half = b.kind === 'made' ? (b.len * (brows.weight || 0.16)) / 2 + b.arch * b.len : b.h / 2;
  return Math.abs(lx) <= b.len / 2 + slack && Math.abs(ly) <= half + slack;
}

// ---------------- expression keys ----------------
export function evalBrows(brows, frame) {
  const k = brows.keys;
  if (!k || !k.length) return NEUTRAL;
  if (frame <= k[0].f) return k[0];
  const last = k[k.length - 1];
  if (frame >= last.f) return last;
  let lo = 0, hi = k.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (k[mid].f <= frame) lo = mid; else hi = mid - 1;
  }
  const a = k[lo], b = k[lo + 1];
  const t = ease(a.e, (frame - a.f) / (b.f - a.f));
  return { lift: lerp(a.lift, b.lift, t), furrow: lerp(a.furrow, b.furrow, t) };
}

// Current expression: a live drag first, then the keys; neutral when there are none.
export function browsNow(brows, frame, overrides) {
  const o = overrides && overrides.get(brows.id);
  return o || evalBrows(brows, frame);
}

const r2 = (v) => Math.round(clamp(v, -1, 1) * 100) / 100;

export function setBrowKey(brows, frame, v, e) {
  frame = Math.round(frame);
  const k = brows.keys;
  const val = { lift: r2(v.lift), furrow: r2(v.furrow) };
  const ex = k.find((q) => q.f === frame);
  if (ex) { Object.assign(ex, val); if (e) ex.e = e; return ex; }
  const key = { f: frame, ...val, e: e || 's' };
  let i = 0;
  while (i < k.length && k[i].f < frame) i++;
  k.splice(i, 0, key);
  return key;
}

// Thin out keys recorded live (Ramer–Douglas–Peucker on both values).
export function simplifyBrowKeys(brows, f0, f1, tol = 0.04) {
  const k = brows.keys;
  const idx = [];
  for (let i = 0; i < k.length; i++) if (k[i].f >= f0 && k[i].f <= f1) idx.push(i);
  if (idx.length < 3) return;
  const keep = new Set([idx[0], idx[idx.length - 1]]);
  const stack = [[0, idx.length - 1]];
  while (stack.length) {
    const [ai, bi] = stack.pop();
    const A = k[idx[ai]], B = k[idx[bi]];
    let max = 0, mi = -1;
    for (let j = ai + 1; j < bi; j++) {
      const M = k[idx[j]];
      const t = (M.f - A.f) / (B.f - A.f);
      const e = Math.max(Math.abs(lerp(A.lift, B.lift, t) - M.lift), Math.abs(lerp(A.furrow, B.furrow, t) - M.furrow)) / tol;
      if (e > max) { max = e; mi = j; }
    }
    if (mi >= 0 && max > 1) { keep.add(idx[mi]); stack.push([ai, mi], [mi, bi]); }
  }
  const drop = new Set(idx.filter((i) => !keep.has(i)));
  brows.keys = k.filter((_, i) => !drop.has(i));
  for (const q of brows.keys) if (q.f >= f0 && q.f <= f1) q.e = 'l';
}

// ---------------- drawing ----------------
// The face's middle (rest x): brows on either side of it turn in opposite directions.
export function browsMidX(brows, part) {
  if (brows.list.length >= 2) {
    let x0 = Infinity, x1 = -Infinity;
    for (const b of brows.list) { x0 = Math.min(x0, b.cx); x1 = Math.max(x1, b.cx); }
    return (x0 + x1) / 2;
  }
  if (part && part.eyes && part.eyes.list.length) {
    let x = 0;
    for (const e of part.eyes.list) x += e.cx;
    return x / part.eyes.list.length;
  }
  return part ? part.pivot.x : 0;
}

// Rest-space middle of the brows (for the control above them).
export function browsCenter(brows) {
  let x = 0, y = 0;
  for (const b of brows.list) { x += b.cx; y += b.cy; }
  const n = brows.list.length || 1;
  return [x / n, y / n];
}

// Where a brow goes for an expression. side -1 = the brow left of the face's middle.
export function browMatrix(b, side, v) {
  const L = b.len;
  const f = clamp(v.furrow || 0, -1, 1), lift = clamp(v.lift || 0, -1, 1);
  const angry = Math.max(0, f), worried = Math.max(0, -f);
  const tilt = -side * f * MAX_TILT; // angry: the inner ends go down
  const dx = -side * angry * L * 0.1; // ...and pull together
  const dy = -lift * L * 0.3 + angry * L * 0.1 - worried * L * 0.06;
  return mul(translateM(dx, dy), aboutPoint(rotateM(tilt), b.cx, b.cy));
}

function traceMadeBrow(ctx, b, side, weight, lift) {
  const L = b.len, T = Math.max(1, L * weight);
  const arch = (b.arch + Math.max(0, lift) * 0.06) * L; // raised brows arch a little more
  const n = 16, top = [], bot = [];
  for (let i = 0; i <= n; i++) {
    const u = -1 + (2 * i) / n;
    const x = (u * L) / 2, y = -arch * (1 - u * u);
    const inner = (1 - side * u) / 2; // 1 at the end nearest the face's middle
    const t = T * (0.25 + 0.75 * Math.sqrt(Math.max(0, 1 - u * u))) * (0.8 + 0.35 * inner);
    top.push([x, y - t / 2]);
    bot.push([x, y + t / 2]);
  }
  ctx.translate(b.cx, b.cy);
  ctx.rotate(b.ang * DEG);
  ctx.beginPath();
  ctx.moveTo(top[0][0], top[0][1]);
  for (let i = 1; i <= n; i++) ctx.lineTo(top[i][0], top[i][1]);
  for (let i = n; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
  ctx.closePath();
  return T;
}

// ctx must already be transformed into the part's world space.
// opts: { rest, overrides, frame, project, drawItem(ctx, item, project) }
export function drawBrows(ctx, brows, part, opts) {
  if (!brows || !brows.list.length) return;
  const v = opts.rest ? NEUTRAL : browsNow(brows, opts.frame, opts.overrides);
  const mid = browsMidX(brows, part);
  // seen from the side, a brow's inner end is the one towards the nose
  const profile = part && part.mouth && part.mouth.view === 'side' ? (part.mouth.facing < 0 ? -1 : 1) : 0;
  for (const b of brows.list) {
    const side = profile ? -profile : b.cx < mid ? -1 : 1;
    const m = browMatrix(b, side, v);
    ctx.save();
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (b.kind === 'made') {
      const T = traceMadeBrow(ctx, b, side, brows.weight || 0.16, v.lift || 0);
      ctx.fillStyle = brows.color;
      ctx.strokeStyle = brows.color;
      ctx.lineJoin = 'round';
      ctx.lineWidth = T * 0.2;
      ctx.fill();
      ctx.stroke();
    } else if (opts.drawItem) {
      for (const it of b.items) opts.drawItem(ctx, it, opts.project);
    }
    ctx.restore();
  }
}

// A small picture of an expression (for the control): two brows in a box of size s at (x, y).
export function drawBrowIcon(ctx, x, y, s, v, color) {
  const f = clamp(v.furrow || 0, -1, 1), lift = clamp(v.lift || 0, -1, 1);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, s * 0.14);
  for (const side of [-1, 1]) {
    const cx = x + side * s * 0.27, cy = y - lift * s * 0.18 + Math.max(0, f) * s * 0.05;
    const a = -side * f * 28 * DEG, hl = s * 0.19;
    const c = Math.cos(a) * hl, sn = Math.sin(a) * hl;
    ctx.beginPath();
    ctx.moveTo(cx - c, cy - sn);
    ctx.quadraticCurveTo(cx, cy - s * 0.08, cx + c, cy + sn);
    ctx.stroke();
  }
  ctx.restore();
}

