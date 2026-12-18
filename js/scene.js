// Scene graph evaluation: turns layers/parts + keyframes into world (stage-space) matrices.
import { evalPose } from './anim.js';
import { poseMatrix, mul, apply, DEG } from './geom.js';
import { autoRadius } from './model.js';

export const REST = Object.freeze({ x: 0, y: 0, rot: 0, sx: 1, sy: 1 });

// opts: { rest: bool (ignore all animation), overrides: Map(id -> pose), noSpin: bool, fps }
export function getPose(obj, frame, opts = {}) {
  if (opts.rest) return REST;
  return (opts.overrides && opts.overrides.get(obj.id)) || evalPose(obj, frame);
}

export function layerMatrix(layer, frame, opts = {}) {
  return poseMatrix(layer.origin.x, layer.origin.y, getPose(layer, frame, opts));
}

export function parentMatrix(layer, part, worlds, frame, opts) {
  if (part.parentId && worlds.has(part.parentId)) return worlds.get(part.parentId);
  return layerMatrix(layer, frame, opts);
}

export function computeWorlds(layer, frame, opts = {}) {
  const out = new Map();
  const byId = new Map(layer.parts.map((p) => [p.id, p]));
  const lm = layerMatrix(layer, frame, opts);
  const fps = opts.fps || 24;
  let worlds0 = null;
  const visiting = new Set();

  const calc = (part) => {
    const done = out.get(part.id);
    if (done) return done;
    if (visiting.has(part.id)) return lm; // broken (cyclic) hierarchy: treat as root
    visiting.add(part.id);
    const parent = part.parentId ? byId.get(part.parentId) : null;
    const pm = parent ? calc(parent) : lm;
    let pose = getPose(part, frame, opts);
    const spin = part.spin;
    if (!opts.rest && !opts.noSpin && spin && spin.mode && spin.mode !== 'none') {
      let extra = 0;
      if (spin.mode === 'constant') {
        extra = (spin.speed || 0) * 360 * (frame / fps);
      } else if (spin.mode === 'roll') {
        if (!worlds0) worlds0 = computeWorlds(layer, 0, { noSpin: true, fps });
        const pm0 = parent ? worlds0.get(parent.id) : layerMatrix(layer, 0, {});
        const pose0 = evalPose(part, 0);
        const P = apply(pm, part.pivot.x + pose.x, part.pivot.y + pose.y);
        const P0 = apply(pm0, part.pivot.x + pose0.x, part.pivot.y + pose0.y);
        // distance travelled along the parent's x axis -> rolling without slipping
        const ax = pm[0], ay = pm[1];
        const axisLen = Math.hypot(ax, ay) || 1;
        const along = ((P[0] - P0[0]) * ax + (P[1] - P0[1]) * ay) / axisLen;
        const r = (spin.radius || autoRadius(part)) * axisLen * Math.abs(pose.sx || 1);
        extra = r > 0.5 ? (along / r / DEG) * (spin.reverse ? -1 : 1) : 0;
      }
      if (extra) pose = { ...pose, rot: pose.rot + extra };
    }
    const m = mul(pm, poseMatrix(part.pivot.x, part.pivot.y, pose));
    out.set(part.id, m);
    visiting.delete(part.id);
    return m;
  };
  for (const p of layer.parts) calc(p);
  out.layerMatrix = lm;
  return out;
}

// World matrix of the parent of `part` (or the layer matrix for root parts).
export function parentWorld(layer, part, worlds, frame, opts) {
  if (part.parentId && worlds.has(part.parentId)) return worlds.get(part.parentId);
  return worlds.layerMatrix || layerMatrix(layer, frame, opts);
}
