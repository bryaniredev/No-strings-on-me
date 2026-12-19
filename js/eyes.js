// Living eyes: automatic blinking and pupils that follow a gaze focal point.
//
// part.eyes = {
//   id,                     // key-track id (gaze keys show on the timeline)
//   list: [eye, ...],       // usually two; all eyes of a part look the same way
//   lid, lash,              // eyelid (skin) colour and lash-line colour
//   pupilScale,             // 1 = pupil size as drawn
//   blink, gapMax, seed,    // auto blink on/off, longest gap in seconds (shortest is always 5 s), timing seed
//   keys: [{ f, x, y, w, e }],  // gaze focal point in stage coordinates; w = 1 look at it, 0 straight ahead
// }
// eye = { kind: 'drawn' | 'made', poly: [x,y,...], cx, cy, rx, ry, px, py, pr, pupil, white, shine, lw }
//   poly is the eye opening (rest space of the part). 'drawn' eyes reuse the artwork's own outline;
//   'made' eyes are drawn completely by the app. (px, py) is where the pupil sits when looking ahead.
import { apply, applyVec, inv, matScale, transformPts, ellipsePts, lerp } from './geom.js';
import { ease } from './anim.js';

const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const MIN_BLINK_GAP = 5; // seconds, always
const BLINK_LEN = 0.2; // seconds a blink takes

export function createEyes() {
  return {
    id: uid('E'),
    list: [],
    lid: '#f4c79a',
    lash: '#1b1414',
    pupilScale: 1,
    blink: true,
    gapMax: 8,
    seed: Math.floor(Math.random() * 1e9),
    keys: [],
  };
}

export function normalizeEyes(e) {
  if (!e.id) e.id = uid('E');
  e.list = e.list || [];
  e.keys = e.keys || [];
  if (e.pupilScale == null) e.pupilScale = 1;
  if (e.blink == null) e.blink = true;
  if (e.gapMax == null) e.gapMax = 8;
  if (e.seed == null) e.seed = Math.floor(Math.random() * 1e9);
  e.lid = e.lid || '#f4c79a';
  e.lash = e.lash || '#1b1414';
  return e;
}

// A procedural eye (for characters drawn without eye whites).
export function makeEye(cx, cy, rx, ry = rx * 1.2) {
  return {
    kind: 'made',
    poly: ellipsePts(cx, cy, rx, ry, 32),
    cx, cy, rx, ry,
    px: cx, py: cy + ry * 0.1, pr: Math.min(rx, ry) * 0.42,
    pupil: '#1b1414', white: '#ffffff', shine: true,
    lw: Math.max(1.5, rx * 0.12),
  };
}

export function eyeFromPoly(poly, extra = {}) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]);
    y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  return {
    kind: 'drawn', poly, cx, cy, rx, ry,
    px: cx, py: cy, pr: Math.min(rx, ry) * 0.35,
    pupil: '#1b1414', white: '#ffffff', shine: false, lw: Math.max(1.5, Math.min(rx, ry) * 0.1),
    ...extra,
  };
}

export function transformEyes(eyes, m) {
  const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  for (const e of eyes.list) {
    e.poly = transformPts(m, e.poly, 2);
    [e.cx, e.cy] = apply(m, e.cx, e.cy);
    [e.px, e.py] = apply(m, e.px, e.py);
    e.rx *= s; e.ry *= s; e.pr *= s; e.lw *= s;
  }
}

// ---------------- blinking ----------------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const schedules = new Map(); // `${seed}|${gapMax}` -> sorted blink start times (seconds)
function blinkTimes(eyes, upTo) {
  const key = `${eyes.seed}|${eyes.gapMax}`;
  let s = schedules.get(key);
  if (!s) {
    s = { times: [], r: rng(eyes.seed) };
    s.times.push(1 + s.r() * 3.5); // first blink 1 – 4.5 s in
    schedules.set(key, s);
  }
  const gapMax = Math.max(MIN_BLINK_GAP, eyes.gapMax);
  while (s.times[s.times.length - 1] < upTo) {
    s.times.push(s.times[s.times.length - 1] + MIN_BLINK_GAP + s.r() * (gapMax - MIN_BLINK_GAP));
  }
  return s.times;
}

// 0 = open, 1 = shut, at time t (seconds)
export function blinkAt(eyes, t) {
  if (!eyes.blink || t < 0) return 0;
  const times = blinkTimes(eyes, t + 1);
  // last blink start <= t
  let lo = 0, hi = times.length - 1, i = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (i < 0) return 0;
  const u = (t - times[i]) / BLINK_LEN;
  if (u >= 1) return 0;
  if (u < 0.4) return u / 0.4; // closing
  if (u < 0.55) return 1; // shut
  return 1 - (u - 0.55) / 0.45; // opening
}

// ---------------- gaze ----------------
export function evalGaze(eyes, frame) {
  const k = eyes.keys;
  if (!k || !k.length) return null;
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
  // when one end looks straight ahead, only the strength changes: keep the other end's point
  const ax = a.w > 0 ? a.x : b.x, ay = a.w > 0 ? a.y : b.y;
  const bx = b.w > 0 ? b.x : a.x, by = b.w > 0 ? b.y : a.y;
  return { x: lerp(ax, bx, t), y: lerp(ay, by, t), w: lerp(a.w, b.w, t) };
}

export function setGazeKey(eyes, frame, g, e) {
  frame = Math.round(frame);
  const k = eyes.keys;
  const v = { x: Math.round(g.x * 10) / 10, y: Math.round(g.y * 10) / 10, w: g.w > 0.5 ? 1 : 0 };
  const ex = k.find((q) => q.f === frame);
  if (ex) { Object.assign(ex, v); if (e) ex.e = e; return ex; }
  const key = { f: frame, ...v, e: e || 's' };
  let i = 0;
  while (i < k.length && k[i].f < frame) i++;
  k.splice(i, 0, key);
  return key;
}

// Thin out keys recorded live (Ramer–Douglas–Peucker on the focal point).
export function simplifyGazeKeys(eyes, f0, f1, tol = 2) {
  const k = eyes.keys;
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
      const e = A.w !== M.w || B.w !== M.w ? Infinity : Math.hypot(lerp(A.x, B.x, t) - M.x, lerp(A.y, B.y, t) - M.y) / tol;
      if (e > max) { max = e; mi = j; }
    }
    if (mi >= 0 && max > 1) { keep.add(idx[mi]); stack.push([ai, mi], [mi, bi]); }
  }
  const drop = new Set(idx.filter((i) => !keep.has(i)));
  eyes.keys = k.filter((_, i) => !drop.has(i));
  for (const q of eyes.keys) if (q.f >= f0 && q.f <= f1) q.e = 'l';
}

// Midpoint of the eyes in stage coordinates.
export function eyesCenter(eyes, world) {
  let x = 0, y = 0;
  for (const e of eyes.list) { x += e.cx; y += e.cy; }
  const n = eyes.list.length || 1;
  return apply(world, x / n, y / n);
}

// Current gaze { x, y, w } (live drag first, then keys), or null for straight ahead.
export function gazeNow(eyes, frame, overrides) {
  const o = overrides && overrides.get(eyes.id);
  return o || evalGaze(eyes, frame);
}

// Direction (rest space, unit) and strength (0..1) the pupils move by, shared by every eye.
function gazeVector(eyes, world, g) {
  if (!g || !(g.w > 0) || !eyes.list.length) return null;
  const [mx, my] = eyesCenter(eyes, world);
  const vx = g.x - mx, vy = g.y - my;
  const dist = Math.hypot(vx, vy);
  if (dist < 1e-6) return null;
  const s = matScale(world) || 1;
  let rx = 0;
  for (const e of eyes.list) rx += e.rx;
  rx = (rx / eyes.list.length) * s;
  const strength = Math.min(1, dist / Math.max(20, rx * 5)) * g.w;
  const [dx, dy] = applyVec(inv(world), vx, vy);
  const l = Math.hypot(dx, dy) || 1;
  return { dx: dx / l, dy: dy / l, strength };
}

// Where the pupil of `e` goes: from its rest spot towards the edge of the area it can move in.
function pupilPos(e, pr, gv) {
  let x = e.px, y = e.py;
  const A = Math.max(0.5, e.rx - pr * 0.95 - (e.kind === 'made' ? e.lw / 2 : 0));
  const B = Math.max(0.5, e.ry - pr * 0.95 - (e.kind === 'made' ? e.lw / 2 : 0));
  // keep the rest spot itself inside the movement area
  let ox = (x - e.cx) / A, oy = (y - e.cy) / B;
  const r = Math.hypot(ox, oy);
  if (r > 1) { ox /= r; oy /= r; x = e.cx + ox * A; y = e.cy + oy * B; }
  if (!gv || gv.strength <= 0) return [x, y];
  const a = (gv.dx * gv.dx) / (A * A) + (gv.dy * gv.dy) / (B * B);
  const b = 2 * ((ox * gv.dx) / A + (oy * gv.dy) / B);
  const c = ox * ox + oy * oy - 1;
  const t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
  return [x + gv.dx * t * gv.strength, y + gv.dy * t * gv.strength];
}

function tracePoly(ctx, poly) {
  ctx.moveTo(poly[0], poly[1]);
  for (let i = 2; i < poly.length; i += 2) ctx.lineTo(poly[i], poly[i + 1]);
  ctx.closePath();
}

// ctx must already be transformed into the part's world space (device px).
// world: the part's stage matrix (for the gaze direction). opts: { rest, overrides, frame, time }
export function drawEyes(ctx, eyes, world, opts) {
  if (!eyes || !eyes.list.length) return;
  const gv = opts.rest ? null : gazeVector(eyes, world, gazeNow(eyes, opts.frame, opts.overrides));
  const shut = opts.rest ? 0 : blinkAt(eyes, opts.time);
  for (const e of eyes.list) {
    const pr = e.pr * (eyes.pupilScale || 1);
    ctx.save();
    ctx.beginPath();
    tracePoly(ctx, e.poly);
    ctx.clip();
    // eye white (covers the pupil that was drawn)
    ctx.fillStyle = e.white || '#fff';
    ctx.fill();
    // pupil
    const [x, y] = pupilPos(e, pr, gv);
    ctx.beginPath();
    ctx.arc(x, y, pr, 0, Math.PI * 2);
    ctx.fillStyle = e.pupil || '#1b1414';
    ctx.fill();
    if (e.shine) {
      ctx.beginPath();
      ctx.arc(x - pr * 0.35, y - pr * 0.38, pr * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fill();
    }
    // eyelid
    if (shut > 0.01) {
      const { cx, cy, rx, ry } = e;
      const yl = lerp(cy - ry * 1.7, cy + ry * 0.85, shut);
      ctx.beginPath();
      ctx.moveTo(cx - rx * 1.6, cy - ry * 2.2);
      ctx.lineTo(cx + rx * 1.6, cy - ry * 2.2);
      ctx.lineTo(cx + rx * 1.6, yl);
      ctx.quadraticCurveTo(cx, yl + ry * 0.5, cx - rx * 1.6, yl);
      ctx.closePath();
      ctx.fillStyle = eyes.lid;
      ctx.fill();
      const lw = Math.max(1, e.lw);
      ctx.strokeStyle = eyes.lash;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (shut > 0.95) {
        ctx.lineWidth = lw * 1.2;
        ctx.moveTo(cx - rx * 0.95, cy + ry * 0.2);
        ctx.quadraticCurveTo(cx, cy + ry * 0.75, cx + rx * 0.95, cy + ry * 0.2);
      } else {
        ctx.lineWidth = lw;
        ctx.moveTo(cx + rx * 1.6, yl);
        ctx.quadraticCurveTo(cx, yl + ry * 0.5, cx - rx * 1.6, yl);
      }
      ctx.stroke();
    }
    ctx.restore();
    if (e.kind === 'made') {
      ctx.beginPath();
      tracePoly(ctx, e.poly);
      ctx.strokeStyle = eyes.lash;
      ctx.lineWidth = e.lw;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }
}
