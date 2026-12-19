// Keyframes: every animatable object (layer or part) has `keys` sorted by frame:
//   { f, x, y, rot, sx, sy, e }   e = easing into the next key: 'l' linear, 's' smooth, 'h' hold
import { lerp } from './geom.js';

const easeFns = {
  l: (t) => t,
  s: (t) => t * t * (3 - 2 * t),
  i: (t) => t * t,
  o: (t) => 1 - (1 - t) * (1 - t),
  h: () => 0,
};

export const ease = (e, t) => (easeFns[e] || easeFns.l)(t);

function findIndex(keys, frame) {
  // last index with keys[i].f <= frame
  let lo = 0, hi = keys.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid].f <= frame) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function evalPose(obj, frame) {
  const k = obj.keys;
  if (!k || !k.length) return obj.base;
  if (frame <= k[0].f) return k[0];
  const last = k[k.length - 1];
  if (frame >= last.f) return last;
  const i = findIndex(k, frame);
  const a = k[i], b = k[i + 1];
  const t = (easeFns[a.e] || easeFns.l)((frame - a.f) / (b.f - a.f));
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    rot: lerp(a.rot, b.rot, t),
    sx: lerp(a.sx, b.sx, t),
    sy: lerp(a.sy, b.sy, t),
  };
}

export const copyPose = (p) => ({ x: p.x, y: p.y, rot: p.rot, sx: p.sx, sy: p.sy });

export function keyAt(obj, frame) {
  return obj.keys.find((k) => k.f === frame) || null;
}

export function setKey(obj, frame, pose, ease) {
  frame = Math.round(frame);
  const k = obj.keys;
  const existing = k.find((q) => q.f === frame);
  if (existing) {
    Object.assign(existing, copyPose(pose));
    if (ease) existing.e = ease;
    return existing;
  }
  const key = { f: frame, ...copyPose(pose), e: ease || 'l' };
  let i = 0;
  while (i < k.length && k[i].f < frame) i++;
  k.splice(i, 0, key);
  return key;
}

export function removeKey(obj, frame) {
  const i = obj.keys.findIndex((k) => k.f === frame);
  if (i >= 0) {
    const [k] = obj.keys.splice(i, 1);
    if (!obj.keys.length && obj.base) obj.base = copyPose(k); // eyes have no base pose: no keys = straight ahead
    return true;
  }
  return false;
}

export function removeKeysInRange(obj, f0, f1) {
  if (f1 < f0) return;
  obj.keys = obj.keys.filter((k) => k.f < f0 || k.f > f1);
}

// Move a set of keys (by frame) by `delta` frames. Keys landing on an existing key replace it.
export function moveKeys(obj, frames, delta) {
  if (!delta) return;
  const moving = obj.keys.filter((k) => frames.includes(k.f));
  const rest = obj.keys.filter((k) => !frames.includes(k.f));
  for (const k of moving) k.f = Math.max(0, k.f + delta);
  const movedFrames = new Set(moving.map((k) => k.f));
  obj.keys = rest.filter((k) => !movedFrames.has(k.f)).concat(moving).sort((a, b) => a.f - b.f);
  // collapse duplicates among moved keys (clamped at 0)
  const seen = new Set();
  obj.keys = obj.keys.filter((k) => (seen.has(k.f) ? false : seen.add(k.f)));
}

// Reduce the number of keys recorded in [f0, f1] while keeping the motion within tolerance.
// Multi-channel Ramer–Douglas–Peucker over linear interpolation.
export function simplifyKeys(obj, f0, f1, tol = { pos: 0.75, rot: 0.75, scale: 0.008 }) {
  const k = obj.keys;
  const idx = [];
  for (let i = 0; i < k.length; i++) if (k[i].f >= f0 && k[i].f <= f1) idx.push(i);
  if (idx.length < 3) return;
  const keep = new Set([idx[0], idx[idx.length - 1]]);
  const err = (a, b, m) => {
    const t = (k[m].f - k[a].f) / (k[b].f - k[a].f);
    return Math.max(
      Math.abs(lerp(k[a].x, k[b].x, t) - k[m].x) / tol.pos,
      Math.abs(lerp(k[a].y, k[b].y, t) - k[m].y) / tol.pos,
      Math.abs(lerp(k[a].rot, k[b].rot, t) - k[m].rot) / tol.rot,
      Math.abs(lerp(k[a].sx, k[b].sx, t) - k[m].sx) / tol.scale,
      Math.abs(lerp(k[a].sy, k[b].sy, t) - k[m].sy) / tol.scale,
    );
  };
  const stack = [[0, idx.length - 1]];
  while (stack.length) {
    const [ai, bi] = stack.pop();
    let max = 0, mi = -1;
    for (let j = ai + 1; j < bi; j++) {
      const e = err(idx[ai], idx[bi], idx[j]);
      if (e > max) { max = e; mi = j; }
    }
    if (mi >= 0 && max > 1) {
      keep.add(idx[mi]);
      stack.push([ai, mi], [mi, bi]);
    }
  }
  const drop = new Set(idx.filter((i) => !keep.has(i)));
  obj.keys = k.filter((_, i) => !drop.has(i));
}

export function allKeyFrames(layer) {
  const s = new Set();
  layer.keys.forEach((k) => s.add(k.f));
  layer.parts.forEach((p) => p.keys.forEach((k) => s.add(k.f)));
  return [...s].sort((a, b) => a - b);
}
