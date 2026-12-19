// Puppet tool: grab parts with fingers / Pencil and move them. Several fingers can control several
// limbs at once. While recording, every grabbed part is keyed on every frame.
import { app, selectPart, changed, currentFrame, emit } from '../app.js';
import { ed, requestRender, partOutline, toScreen } from '../editor.js';
import { checkpoint } from '../history.js';
import { hitTest } from '../render.js';
import { computeWorlds, getPose, parentWorld, layerMatrix } from '../scene.js';
import { apply, applyVec, inv, angleOf, normAngle, dist, clamp } from '../geom.js';
import { findPart } from '../model.js';
import { copyPose, setKey, removeKeysInRange, simplifyKeys } from '../anim.js';
import { eyesCenter, gazeNow, setGazeKey, simplifyGazeKeys } from '../eyes.js';
import { activeLayer } from '../app.js';
import { toast } from '../ui.js';

const GAZE_DEAD_PX = 14; // a focal point this close to the eyes (on screen) means "straight ahead"

// The gaze handles of the selected character: one per part with eyes.
function gazeTargets() {
  const layer = activeLayer();
  if (!layer || !layer.visible || layer.locked) return [];
  const worlds = ed.worlds.get(layer.id);
  if (!worlds) return [];
  const out = [];
  for (const part of layer.parts) {
    const eyes = part.eyes;
    if (!eyes || !eyes.list.length || part.visible === false || !worlds.get(part.id)) continue;
    const M = eyesCenter(eyes, worlds.get(part.id));
    const g = gazeNow(eyes, currentFrame(), app.overrides);
    const w = g ? g.w : 0;
    const H = w > 0 ? [M[0] + (g.x - M[0]) * w, M[1] + (g.y - M[1]) * w] : M;
    out.push({ layer, part, eyes, M, H, w });
  }
  return out;
}

const opts = () => ({ overrides: app.overrides, fps: app.project.fps });

function resolveMode(part) {
  const m = app.settings.puppetMode;
  const child = !!part.parentId;
  if (m === 'move') return child ? 'move' : 'layer-move';
  if (m === 'rotate') return 'rotate';
  if (m === 'scale') return child ? 'scale' : 'layer-scale';
  if (m === 'ik') return child ? 'ik' : 'layer-move';
  return child ? 'rotate' : 'layer-move';
}

function ensureOverride(obj, frame) {
  let o = app.overrides.get(obj.id);
  if (!o) {
    o = copyPose(getPose(obj, frame, opts()));
    app.overrides.set(obj.id, o);
  }
  return o;
}

export const puppet = {
  id: 'puppet', name: 'Puppet', icon: 'puppet', key: 'v', multi: true, fingerAlways: true,
  drags: new Map(),

  hit(p) {
    const tol = (p.type === 'touch' ? 16 : 6) / ed.view.zoom;
    return hitTest(app.project, p.x, p.y, { worlds: ed.worlds, skipLocked: true, tol, q: ed.q });
  },
  hitGaze(p) {
    const ts = gazeTargets();
    if (!ts.length) return null;
    if (app.settings.puppetMode === 'look') {
      // anywhere: the character whose eyes are nearest
      let best = ts[0], bd = Infinity;
      for (const t of ts) { const dd = dist(t.M[0], t.M[1], p.x, p.y); if (dd < bd) { bd = dd; best = t; } }
      return { ...best, direct: true };
    }
    if (!app.settings.showJoints) return null; // the ◎ handles are hidden with the joints
    const r = p.type === 'touch' ? 24 : 15;
    for (const t of ts) {
      const [x, y] = toScreen(t.H[0], t.H[1]);
      if (Math.hypot(x - p.sx, y - p.sy) <= r) return t;
    }
    return null;
  },
  wantsPointer(p) {
    return !!(this.hitGaze(p) || this.hit(p));
  },

  gazeFrom(d, p) {
    const fx = p.x + d.off[0], fy = p.y + d.off[1];
    const worlds = computeWorlds(d.layer, currentFrame(), opts());
    const M = eyesCenter(d.eyes, worlds.get(d.part.id));
    const [ax, ay] = toScreen(M[0], M[1]), [bx, by] = toScreen(fx, fy);
    const w = Math.hypot(ax - bx, ay - by) < GAZE_DEAD_PX ? 0 : 1;
    return { x: fx, y: fy, w };
  },

  downGaze(p, t) {
    for (const d of this.drags.values()) if (d.eyes === t.eyes) return;
    if (!this.drags.size && !app.recording && !app.playing) checkpoint();
    if (app.activePartId !== t.part.id) selectPart(t.layer.id, t.part.id);
    const off = t.direct ? [0, 0] : [t.H[0] - p.x, t.H[1] - p.y];
    const d = { id: p.id, kind: 'gaze', layer: t.layer, part: t.part, eyes: t.eyes, objs: [t.eyes], off, lastRec: new Map(), recStart: new Map() };
    app.overrides.set(t.eyes.id, this.gazeFrom(d, p));
    this.drags.set(p.id, d);
    if (app.recording) this.recordDrag(d, Math.round(app.frameF));
  },

  down(p) {
    const gt = this.hitGaze(p);
    if (gt) { this.downGaze(p, gt); return; }
    if (app.settings.puppetMode === 'look') {
      toast('This character has no eyes yet: Rig mode → Eyes tool, then tap each eye.', 4000);
      return;
    }
    const hit = this.hit(p);
    if (!hit) return;
    const { layer, part } = hit;
    const mode = resolveMode(part);
    const objs = mode.startsWith('layer') ? [layer] : [part];
    // ignore a second finger on something that is already being moved
    for (const d of this.drags.values()) if (d.objs.some((o) => objs.includes(o))) return;
    if (!this.drags.size && !app.recording && !app.playing) checkpoint();
    if (app.activePartId !== part.id) selectPart(layer.id, part.id);

    const frame = currentFrame();
    const d = { id: p.id, layer, part, mode, objs, start: [p.x, p.y], lastRec: new Map(), recStart: new Map() };
    if (mode === 'ik') {
      const chain = [part];
      let q = part;
      while (chain.length < app.settings.ikChain && q.parentId) {
        const par = findPart(layer, q.parentId);
        if (!par || !par.parentId) break;
        chain.push(par);
        q = par;
      }
      d.objs = chain;
      const worlds = computeWorlds(layer, frame, opts());
      d.eff = apply(inv(worlds.get(part.id)), p.x, p.y);
    }
    for (const o of d.objs) ensureOverride(o, frame);
    d.startPose = copyPose(app.overrides.get(d.objs[0].id));
    if (mode === 'rotate') {
      const worlds = computeWorlds(layer, frame, opts());
      const pw = parentWorld(layer, part, worlds, frame, opts());
      const pose = d.startPose;
      const [lx, ly] = apply(inv(pw), p.x, p.y);
      d.last = angleOf(lx - (part.pivot.x + pose.x), ly - (part.pivot.y + pose.y));
      d.acc = 0;
    }
    this.drags.set(p.id, d);
    if (app.recording) this.recordDrag(d, Math.round(app.frameF));
  },

  move(p) {
    const d = this.drags.get(p.id);
    if (!d) return;
    if (d.kind === 'gaze') { app.overrides.set(d.eyes.id, this.gazeFrom(d, p)); return; }
    const frame = currentFrame();
    const { layer, part } = d;
    const sp = d.startPose;
    if (d.mode === 'layer-move') {
      const o = app.overrides.get(layer.id);
      o.x = sp.x + (p.x - d.start[0]);
      o.y = sp.y + (p.y - d.start[1]);
    } else if (d.mode === 'layer-scale') {
      const o = app.overrides.get(layer.id);
      const lm = layerMatrix(layer, frame, opts());
      const [jx, jy] = apply(lm, layer.origin.x, layer.origin.y);
      const f = clamp(dist(p.x, p.y, jx, jy) / Math.max(4, dist(d.start[0], d.start[1], jx, jy)), 0.05, 20);
      o.sx = sp.sx * f;
      o.sy = sp.sy * f;
    } else {
      const worlds = computeWorlds(layer, frame, opts());
      const pw = parentWorld(layer, part, worlds, frame, opts());
      const o = app.overrides.get(part.id);
      if (d.mode === 'rotate') {
        const [lx, ly] = apply(inv(pw), p.x, p.y);
        const a = angleOf(lx - (part.pivot.x + o.x), ly - (part.pivot.y + o.y));
        d.acc += normAngle(a - d.last);
        d.last = a;
        o.rot = sp.rot + d.acc;
      } else if (d.mode === 'move') {
        const [dx, dy] = applyVec(inv(pw), p.x - d.start[0], p.y - d.start[1]);
        o.x = sp.x + dx;
        o.y = sp.y + dy;
      } else if (d.mode === 'scale') {
        const [jx, jy] = apply(pw, part.pivot.x + o.x, part.pivot.y + o.y);
        const f = clamp(dist(p.x, p.y, jx, jy) / Math.max(4, dist(d.start[0], d.start[1], jx, jy)), 0.05, 20);
        o.sx = sp.sx * f;
        o.sy = sp.sy * f;
      } else if (d.mode === 'ik') {
        this.solveIK(d, [p.x, p.y], frame);
      }
    }
    d.target = [p.x, p.y];
  },

  // Cyclic coordinate descent: rotate each joint of the chain so the grabbed point reaches the finger.
  solveIK(d, target, frame) {
    const { layer, part } = d;
    for (let iter = 0; iter < 10; iter++) {
      for (const j of d.objs) {
        const worlds = computeWorlds(layer, frame, opts());
        const E = apply(worlds.get(part.id), d.eff[0], d.eff[1]);
        if (dist(E[0], E[1], target[0], target[1]) < 0.3) return;
        const pinv = inv(parentWorld(layer, j, worlds, frame, opts()));
        const o = app.overrides.get(j.id);
        const jx = j.pivot.x + o.x, jy = j.pivot.y + o.y;
        const [ex, ey] = apply(pinv, E[0], E[1]);
        const [tx, ty] = apply(pinv, target[0], target[1]);
        if (dist(ex, ey, jx, jy) < 1e-3) continue;
        o.rot += normAngle(angleOf(tx - jx, ty - jy) - angleOf(ex - jx, ey - jy));
      }
    }
  },

  recordDrag(d, fi) {
    if (d.kind === 'gaze') {
      const g = app.overrides.get(d.eyes.id);
      if (!g) return;
      const last = d.lastRec.get(d.eyes.id);
      const from = last == null ? fi : last + 1;
      if (fi >= from) removeKeysInRange(d.eyes, from, fi);
      setGazeKey(d.eyes, fi, g, 'l');
      d.lastRec.set(d.eyes.id, fi);
      if (!d.recStart.has(d.eyes.id)) d.recStart.set(d.eyes.id, fi);
      return;
    }
    for (const obj of d.objs) {
      const pose = app.overrides.get(obj.id);
      if (!pose) continue;
      const last = d.lastRec.get(obj.id);
      const from = last == null ? fi : last + 1;
      if (fi >= from) removeKeysInRange(obj, from, fi);
      setKey(obj, fi, pose);
      d.lastRec.set(obj.id, fi);
      if (!d.recStart.has(obj.id)) d.recStart.set(obj.id, fi);
    }
  },

  finishRecording(d) {
    for (const obj of d.objs) {
      const a = d.recStart.get(obj.id), b = d.lastRec.get(obj.id);
      if (a != null && b != null) {
        if (d.kind === 'gaze') simplifyGazeKeys(obj, a, b);
        else simplifyKeys(obj, a, b);
      }
    }
    d.recStart.clear();
    d.lastRec.clear();
  },

  // called by the player on every new frame while recording
  onRecordTick(fi) {
    for (const d of this.drags.values()) this.recordDrag(d, fi);
  },
  onRecordStop() {
    for (const d of this.drags.values()) this.finishRecording(d);
  },

  up(p) {
    const d = this.drags.get(p.id);
    if (!d) return;
    this.drags.delete(p.id);
    if (app.recording) {
      this.recordDrag(d, Math.round(app.frameF));
      this.finishRecording(d);
    } else if (!app.playing && !app.countdown) {
      for (const obj of d.objs) {
        const pose = app.overrides.get(obj.id);
        if (!pose) continue;
        if (d.kind === 'gaze') setGazeKey(obj, app.frame, pose);
        else setKey(obj, app.frame, pose);
      }
    }
    for (const obj of d.objs) {
      // keep the override if another finger still drives the same object
      if (![...this.drags.values()].some((x) => x.objs.includes(obj))) app.overrides.delete(obj.id);
    }
    changed('keys');
    emit('keys');
    requestRender();
  },

  // The ◎ focal point: between the eyes = straight ahead; drag it away and the pupils follow.
  drawGaze(ctx) {
    const look = app.settings.puppetMode === 'look';
    const dragging = [...this.drags.values()].some((d) => d.kind === 'gaze');
    if (!look && !dragging && !app.settings.showJoints) return;
    if (app.playing && !app.recording) return;
    const dpr = ed.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const t of gazeTargets()) {
      const [mx, my] = toScreen(t.M[0], t.M[1]).map((v) => v * dpr);
      const [hx, hy] = toScreen(t.H[0], t.H[1]).map((v) => v * dpr);
      if (t.w > 0) {
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.strokeStyle = 'rgba(255,138,61,0.9)';
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(mx, my, 3 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,138,61,0.9)'; ctx.fill();
      }
      const r = 11 * dpr;
      ctx.beginPath(); ctx.arc(hx, hy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(20,20,28,0.35)'; ctx.fill();
      ctx.strokeStyle = '#ff8a3d'; ctx.lineWidth = 2 * dpr; ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hx - r - 4 * dpr, hy); ctx.lineTo(hx - r * 0.45, hy);
      ctx.moveTo(hx + r * 0.45, hy); ctx.lineTo(hx + r + 4 * dpr, hy);
      ctx.moveTo(hx, hy - r - 4 * dpr); ctx.lineTo(hx, hy - r * 0.45);
      ctx.moveTo(hx, hy + r * 0.45); ctx.lineTo(hx, hy + r + 4 * dpr);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(hx, hy, 2.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#ff8a3d'; ctx.fill();
    }
  },

  cancel(p) {
    const d = this.drags.get(p.id);
    if (!d) return;
    this.drags.delete(p.id);
    for (const obj of d.objs) app.overrides.delete(obj.id);
    requestRender();
  },

  overlay(ctx) {
    this.drawGaze(ctx);
    for (const d of this.drags.values()) {
      if (d.kind === 'gaze') continue;
      const worlds = ed.worlds.get(d.layer.id);
      if (!worlds) continue;
      if (d.mode.startsWith('layer')) {
        for (const part of d.layer.parts) if (worlds.get(part.id)) partOutline(ctx, part, worlds.get(part.id), '#ff8a3d', false);
      } else {
        for (const obj of d.objs) if (worlds.get(obj.id)) partOutline(ctx, obj, worlds.get(obj.id), '#ff8a3d', false);
      }
      if (d.mode === 'ik' && d.target) {
        const [x, y] = toScreen(d.target[0], d.target[1]);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.arc(x * ed.dpr, y * ed.dpr, 10 * ed.dpr, 0, Math.PI * 2);
        ctx.strokeStyle = '#ff8a3d';
        ctx.lineWidth = 2 * ed.dpr;
        ctx.stroke();
      }
    }
  },
};
