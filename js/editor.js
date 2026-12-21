// Stage editor: view (pan/zoom), render loop, overlays and pointer routing to tools.
import { app, emit, on, activeLayer, activePart, currentFrame, selectPart, changed } from './app.js';
import { renderScene, clearCaches, sweepCaches } from './render.js';
import { computeWorlds } from './scene.js';
import { inv, apply, mul, clamp, transformBBox } from './geom.js';
import { createLayer, createPart, partBBox, touchPart, autoPivot, autoOrigin, findPart } from './model.js';
import { checkpoint } from './history.js';
import { toast } from './ui.js';
import { getTool } from './tools/index.js';
import { mouthBox } from './mouth.js';

export const ed = {
  canvas: null,
  ctx: null,
  dpr: 1,
  cssW: 1,
  cssH: 1,
  view: { x: 0, y: 0, zoom: 1 },
  q: 1,
  worlds: new Map(),
  gesturing: false,
  spaceDown: false,
};

// ---------------- view ----------------
export const viewMatrix = () => [ed.view.zoom, 0, 0, ed.view.zoom, ed.view.x, ed.view.y];
export const baseMatrix = () => mul([ed.dpr, 0, 0, ed.dpr, 0, 0], viewMatrix());

export function toStage(clientX, clientY) {
  const r = ed.canvas.getBoundingClientRect();
  const x = clientX - r.left, y = clientY - r.top;
  return [(x - ed.view.x) / ed.view.zoom, (y - ed.view.y) / ed.view.zoom];
}
export const toScreen = (x, y) => [x * ed.view.zoom + ed.view.x, y * ed.view.zoom + ed.view.y];

export function fitView() {
  const p = app.project;
  if (!p) return;
  const pad = 24;
  const z = Math.min((ed.cssW - pad * 2) / p.width, (ed.cssH - pad * 2) / p.height);
  ed.view.zoom = Math.max(0.05, z);
  ed.view.x = (ed.cssW - p.width * ed.view.zoom) / 2;
  ed.view.y = (ed.cssH - p.height * ed.view.zoom) / 2;
  updateQuality();
  requestRender();
  emit('view');
}

export function zoomBy(f, cx = ed.cssW / 2, cy = ed.cssH / 2) {
  const z = clamp(ed.view.zoom * f, 0.05, 12);
  const k = z / ed.view.zoom;
  ed.view.x = cx - (cx - ed.view.x) * k;
  ed.view.y = cy - (cy - ed.view.y) * k;
  ed.view.zoom = z;
  if (!ed.gesturing) updateQuality();
  requestRender();
  emit('view');
}

const Q_STEPS = [0.5, 0.75, 1, 1.5, 2, 2.5, 3];
function updateQuality() {
  const want = ed.view.zoom * ed.dpr;
  let q = Q_STEPS[Q_STEPS.length - 1];
  for (const s of Q_STEPS) if (s >= want * 0.9) { q = s; break; }
  if (q !== ed.q) { ed.q = q; requestRender(); }
}

// ---------------- frame / scene helpers ----------------
export const isRest = () => app.mode === 'rig';
export function sceneOpts() {
  return { rest: isRest(), overrides: app.overrides, fps: app.project.fps };
}
export function worldsFor(layer) {
  return computeWorlds(layer, currentFrame(), sceneOpts());
}
export function partWorld(layer, part) {
  return worldsFor(layer).get(part.id);
}

// Make sure there is an editable layer + part to draw into.
export function drawTarget({ create = true } = {}) {
  const p = app.project;
  let layer = activeLayer();
  if (!layer) {
    if (!create) return null;
    layer = createLayer(p, 'Layer 1');
    p.layers.push(layer);
    app.activeLayerId = layer.id;
    emit('layers');
  }
  if (layer.locked) { toast(`"${layer.name}" is locked. Unlock it in the Layers panel.`); return null; }
  if (!layer.visible) { toast(`"${layer.name}" is hidden.`); return null; }
  let part = activePart();
  if (!part) {
    if (!create) return null;
    part = createPart(layer.parts.length ? `Part ${layer.parts.length + 1}` : 'Body');
    layer.parts.push(part);
    selectPart(layer.id, part.id);
    emit('parts');
  }
  const world = partWorld(layer, part);
  return { layer, part, world, inv: inv(world) };
}

export function contentChanged(layer, part) {
  touchPart(part);
  autoPivot(part);
  autoOrigin(layer);
  changed('content');
  emit('parts');
  requestRender();
}

// ---------------- rendering ----------------
let needRender = false;
export function requestRender() {
  if (needRender) return;
  needRender = true;
  requestAnimationFrame(renderNow);
}

function renderNow() {
  needRender = false;
  const { ctx, canvas } = ed;
  const p = app.project;
  if (!p || !ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#2b2d36';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const base = baseMatrix();
  ctx.setTransform(base[0], base[1], base[2], base[3], base[4], base[5]);
  ctx.fillStyle = p.background;
  ctx.fillRect(0, 0, p.width, p.height);

  const frame = currentFrame();
  const rest = isRest();
  // onion skin: previous/next frames of the active layer
  if (app.settings.onion && app.mode === 'animate' && !app.playing && activeLayer()) {
    const only = new Set([app.activeLayerId]);
    for (const [df, a] of [[-4, 0.22], [4, 0.14]]) {
      const f = frame + df;
      if (f < 0 || f >= p.frames) continue;
      renderScene(ctx, p, f, { base, q: ed.q, onlyLayerIds: only, alpha: a, skipMouth: true });
    }
  }
  ed.worlds = renderScene(ctx, p, frame, {
    base,
    rest,
    overrides: app.overrides,
    q: ed.q,
    activeLayerId: app.activeLayerId,
    dimOthers: app.settings.dimOthers && app.mode !== 'animate',
    mouthPreview: rest && app.tools.rig === 'mouth' ? 'A' : null,
    preview: app.contentPreview,
  });

  // darken everything outside the stage
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const [sx, sy] = toScreen(0, 0);
  const [ex, ey] = toScreen(p.width, p.height);
  const d = ed.dpr;
  ctx.beginPath();
  ctx.rect(0, 0, canvas.width, canvas.height);
  ctx.rect(sx * d, sy * d, (ex - sx) * d, (ey - sy) * d);
  ctx.fillStyle = 'rgba(28,29,36,0.72)';
  ctx.fill('evenodd');
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(sx * d + 0.5, sy * d + 0.5, (ex - sx) * d - 1, (ey - sy) * d - 1);

  drawOverlays(ctx);
}

// ---------------- overlays ----------------
// Overlays are drawn in screen space (CSS px * dpr) so lines stay crisp at any zoom.
function scr(m, x, y) {
  const [a, b] = apply(m, x, y);
  const [c, e] = toScreen(a, b);
  return [c * ed.dpr, e * ed.dpr];
}

export function strokePolyScreen(ctx, m, pts, closed = true) {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y] = scr(m, pts[i], pts[i + 1]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (closed) ctx.closePath();
}

export function partOutline(ctx, part, world, color = '#4cc3ff', dashed = true) {
  const bb = partBBox(part);
  if (!bb) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineWidth = 1.5 * ed.dpr;
  ctx.strokeStyle = color;
  if (dashed) ctx.setLineDash([5 * ed.dpr, 4 * ed.dpr]);
  const clip = part.clips && part.clips.length ? part.clips[part.clips.length - 1] : null;
  if (clip) strokePolyScreen(ctx, world, clip);
  else strokePolyScreen(ctx, world, [bb.x, bb.y, bb.x + bb.w, bb.y, bb.x + bb.w, bb.y + bb.h, bb.x, bb.y + bb.h]);
  ctx.stroke();
  ctx.restore();
}

export function pivotScreen(part, world) {
  return scr(world, part.pivot.x, part.pivot.y);
}

export function drawJoints(ctx, layer, worlds, { selectedId, bones = true, small = false } = {}) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const d = ed.dpr;
  if (bones) {
    for (const part of layer.parts) {
      if (!part.parentId || !part.visible) continue;
      const parent = findPart(layer, part.parentId);
      if (!parent) continue;
      const [ax, ay] = pivotScreen(parent, worlds.get(parent.id));
      const [bx, by] = pivotScreen(part, worlds.get(part.id));
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 3 * d;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,138,61,0.95)';
      ctx.lineWidth = 1.5 * d;
      ctx.stroke();
    }
  }
  for (const part of layer.parts) {
    if (!part.visible || !partBBox(part)) continue;
    const [x, y] = pivotScreen(part, worlds.get(part.id));
    const sel = part.id === selectedId;
    const r = (sel ? 8 : small ? 4.5 : 6) * d;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = sel ? '#ff8a3d' : part.parentId ? 'rgba(255,255,255,0.95)' : '#4cc3ff';
    ctx.fill();
    ctx.lineWidth = 2 * d;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.stroke();
  }
  ctx.restore();
}

export function mouthCorners(part, world) {
  const m = part.mouth;
  const r = ((m.rot || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const pt = (lx, ly) => scr(world, m.x + lx * c - ly * s, m.y + lx * s + ly * c);
  const [x0, y0, x1, y1] = mouthBox(m);
  const f = m.facing < 0 ? -1 : 1;
  return {
    center: scr(world, m.x, m.y),
    corners: [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)],
    // side view: from inside the face to just past the lips
    arrow: m.view === 'side' ? [pt(-f * m.w * 0.5, m.h * 0.2), pt(f * m.w * 0.55, m.h * 0.2)] : null,
  };
}

function drawOverlays(ctx) {
  const p = app.project;
  const layer = activeLayer();
  const part = activePart();
  if (layer && layer.visible) {
    const worlds = ed.worlds.get(layer.id);
    if (worlds) {
      if (app.mode === 'rig') {
        if (part && worlds.get(part.id)) partOutline(ctx, part, worlds.get(part.id));
        drawJoints(ctx, layer, worlds, { selectedId: part && part.id });
        if (part && part.mouth && worlds.get(part.id)) drawMouthGizmo(ctx, part, worlds.get(part.id));
      } else if (app.mode === 'animate') {
        if (app.settings.showJoints) drawJoints(ctx, layer, worlds, { selectedId: part && part.id, bones: false, small: true });
      } else if (app.mode === 'draw' && part && worlds.get(part.id) && !app.playing) {
        partOutline(ctx, part, worlds.get(part.id), 'rgba(76,195,255,0.45)');
      }
    }
  }
  const tool = getTool(app.mode, app.tools[app.mode]);
  if (tool && tool.overlay) {
    ctx.save();
    tool.overlay(ctx);
    ctx.restore();
  }
  if (app.countdown > 0) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, 0, ed.canvas.width, ed.canvas.height);
    ctx.fillStyle = '#ff3b4f';
    ctx.font = `bold ${120 * ed.dpr}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(app.countdown), ed.canvas.width / 2, ed.canvas.height / 2);
    ctx.font = `600 ${18 * ed.dpr}px -apple-system, system-ui, sans-serif`;
    ctx.fillStyle = '#fff';
    ctx.fillText('Grab the parts you want to move…', ed.canvas.width / 2, ed.canvas.height / 2 + 90 * ed.dpr);
    ctx.restore();
  }
  void p;
}

function drawMouthGizmo(ctx, part, world) {
  const { corners, arrow } = mouthCorners(part, world);
  const d = ed.dpr;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = '#ff8a3d';
  ctx.lineWidth = 1.5 * d;
  ctx.setLineDash([4 * d, 3 * d]);
  ctx.beginPath();
  corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  if (arrow) {
    // which way the face looks
    const [[ax, ay], [bx, by]] = arrow;
    const a = Math.atan2(by - ay, bx - ax), hl = 9 * d;
    ctx.strokeStyle = '#ff8a3d';
    ctx.lineWidth = 2 * d;
    ctx.beginPath();
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    ctx.moveTo(bx - hl * Math.cos(a - 0.5), by - hl * Math.sin(a - 0.5)); ctx.lineTo(bx, by);
    ctx.lineTo(bx - hl * Math.cos(a + 0.5), by - hl * Math.sin(a + 0.5));
    ctx.stroke();
  }
  if (app.tools.rig === 'mouth') {
    for (const [x, y] of corners) {
      ctx.beginPath();
      ctx.arc(x, y, 7 * d, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#ff8a3d';
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Draw a rest-space bbox transformed by m with handles (used by the transform tool).
export function drawBoxHandles(ctx, m, bb, rotHandle = true) {
  const d = ed.dpr;
  const c = [
    scr(m, bb.x, bb.y), scr(m, bb.x + bb.w, bb.y), scr(m, bb.x + bb.w, bb.y + bb.h), scr(m, bb.x, bb.y + bb.h),
  ];
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = '#4cc3ff';
  ctx.lineWidth = 1.5 * d;
  ctx.beginPath();
  c.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  const top = scr(m, bb.x + bb.w / 2, bb.y);
  let rot = null;
  if (rotHandle) {
    const [tx, ty] = top;
    const [cx, cy] = scr(m, bb.x + bb.w / 2, bb.y + bb.h / 2);
    const dx = tx - cx, dy = ty - cy, l = Math.hypot(dx, dy) || 1;
    rot = [tx + (dx / l) * 34 * d, ty + (dy / l) * 34 * d];
    ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(rot[0], rot[1]); ctx.stroke();
    ctx.beginPath(); ctx.arc(rot[0], rot[1], 9 * d, 0, Math.PI * 2);
    ctx.fillStyle = '#4cc3ff'; ctx.fill();
  }
  for (const [x, y] of c) {
    ctx.beginPath();
    ctx.rect(x - 8 * d, y - 8 * d, 16 * d, 16 * d);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  return { corners: c.map(([x, y]) => [x / d, y / d]), rot: rot && [rot[0] / d, rot[1] / d] };
}

// ---------------- input ----------------
const pointers = new Map();
let navState = null;

function currentTool() {
  return getTool(app.mode, app.tools[app.mode]);
}

function mkPtr(e) {
  const [x, y] = toStage(e.clientX, e.clientY);
  const r = ed.canvas.getBoundingClientRect();
  return {
    id: e.pointerId,
    type: e.pointerType || 'mouse',
    x, y,
    sx: e.clientX - r.left,
    sy: e.clientY - r.top,
    pressure: e.pointerType === 'pen' ? (e.pressure || 0.5) : 1,
    e,
  };
}

function navPointers() {
  return [...pointers.values()].filter((p) => p.role === 'nav');
}

function resetNav() {
  const np = navPointers();
  if (!np.length) { navState = null; ed.gesturing = false; updateQuality(); requestRender(); return; }
  ed.gesturing = true;
  const cx = np.reduce((s, p) => s + p.cx, 0) / np.length;
  const cy = np.reduce((s, p) => s + p.cy, 0) / np.length;
  const dist = np.length > 1 ? Math.hypot(np[0].cx - np[1].cx, np[0].cy - np[1].cy) : 0;
  navState = { cx, cy, dist, view: { ...ed.view }, n: np.length };
}

function moveNav() {
  const np = navPointers();
  if (!navState || np.length !== navState.n) { resetNav(); return; }
  const cx = np.reduce((s, p) => s + p.cx, 0) / np.length;
  const cy = np.reduce((s, p) => s + p.cy, 0) / np.length;
  const r = ed.canvas.getBoundingClientRect();
  let z = navState.view.zoom;
  if (np.length > 1 && navState.dist > 10) {
    const dist = Math.hypot(np[0].cx - np[1].cx, np[0].cy - np[1].cy);
    z = clamp(navState.view.zoom * (dist / navState.dist), 0.05, 12);
  }
  // keep the stage point that was under the start centre under the current centre
  const sx = (navState.cx - r.left - navState.view.x) / navState.view.zoom;
  const sy = (navState.cy - r.top - navState.view.y) / navState.view.zoom;
  ed.view.zoom = z;
  ed.view.x = cx - r.left - sx * z;
  ed.view.y = cy - r.top - sy * z;
  requestRender();
  emit('view');
}

function onDown(e) {
  if (!app.project) return;
  e.preventDefault();
  try { ed.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const tool = currentTool();
  if (e.pointerType === 'pen' && !app.penSeen) { app.penSeen = true; emit('pen'); }
  const p = mkPtr(e);
  p.cx = e.clientX; p.cy = e.clientY; p.t0 = performance.now();
  let role;
  if (e.pointerType === 'mouse') {
    role = e.button === 1 || e.button === 2 || ed.spaceDown ? 'nav' : 'tool';
  } else if (e.pointerType === 'pen') {
    role = 'tool';
    // palm rejection: a pencil touching down cancels finger strokes in progress
    for (const q of pointers.values()) {
      if (q.role === 'tool' && q.type === 'touch' && !(tool && tool.multi)) {
        tool && tool.cancel && tool.cancel(q);
        q.role = 'ignore';
      }
    }
  } else {
    const toolTouches = [...pointers.values()].filter((q) => q.role === 'tool' && q.type === 'touch');
    if (navPointers().length) role = 'nav';
    else if (tool && tool.multi) role = tool.wantsPointer && !tool.wantsPointer(p) ? 'nav' : 'tool';
    else if (app.penSeen && !app.settings.fingerDraws && !(tool && tool.fingerAlways)) role = 'nav';
    else if (toolTouches.length) {
      const first = toolTouches[0];
      if (p.t0 - first.t0 < 350) {
        tool && tool.cancel && tool.cancel(first);
        first.role = 'nav';
        role = 'nav';
      } else role = 'ignore';
    } else if ([...pointers.values()].some((q) => q.role === 'tool' && q.type === 'pen')) role = 'ignore';
    else role = 'tool';
  }
  p.role = role;
  pointers.set(e.pointerId, p);
  if (role === 'nav') resetNav();
  else if (role === 'tool' && tool && tool.down) {
    if (!tool.multi && [...pointers.values()].some((q) => q !== p && q.role === 'tool')) { p.role = 'ignore'; return; }
    tool.down(p);
    requestRender();
  }
}

function onMove(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  e.preventDefault();
  p.cx = e.clientX; p.cy = e.clientY;
  if (p.role === 'nav') { moveNav(); return; }
  if (p.role !== 'tool') return;
  const tool = currentTool();
  if (!tool || !tool.move) return;
  const evs = tool.coalesce && e.getCoalescedEvents ? e.getCoalescedEvents() : null;
  const list = evs && evs.length ? evs : [e];
  for (const ev of list) {
    const q = mkPtr(ev);
    q.role = p.role; q.t0 = p.t0; q.cx = ev.clientX; q.cy = ev.clientY;
    Object.assign(p, { x: q.x, y: q.y, sx: q.sx, sy: q.sy, pressure: q.pressure, e: ev });
    tool.move(p);
  }
  requestRender();
}

function onUp(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  pointers.delete(e.pointerId);
  if (p.role === 'nav') { resetNav(); return; }
  if (p.role !== 'tool') return;
  const tool = currentTool();
  if (!tool) return;
  if (e.type === 'pointercancel') {
    tool.cancel ? tool.cancel(p) : tool.up && tool.up(p);
  } else if (tool.up) {
    const q = mkPtr(e);
    Object.assign(p, { x: q.x, y: q.y, sx: q.sx, sy: q.sy });
    tool.up(p);
  }
  requestRender();
}

export function cancelAllPointers() {
  const tool = currentTool();
  for (const p of pointers.values()) if (p.role === 'tool' && tool && tool.cancel) tool.cancel(p);
  pointers.clear();
  navState = null;
  ed.gesturing = false;
}

export const activeToolPointers = () => [...pointers.values()].filter((p) => p.role === 'tool');

function onWheel(e) {
  e.preventDefault();
  const r = ed.canvas.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) {
    zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
  } else {
    ed.view.x -= e.deltaX;
    ed.view.y -= e.deltaY;
    requestRender();
  }
  clearTimeout(onWheel.t);
  onWheel.t = setTimeout(updateQuality, 200);
}

// ---------------- setup ----------------
export function initEditor(canvas) {
  ed.canvas = canvas;
  ed.ctx = canvas.getContext('2d');
  const wrap = canvas.parentElement;
  const resize = () => {
    const r = wrap.getBoundingClientRect();
    const first = ed.cssW <= 1;
    const oldW = ed.cssW, oldH = ed.cssH;
    ed.dpr = Math.min(window.devicePixelRatio || 1, 2);
    ed.cssW = Math.max(1, r.width);
    ed.cssH = Math.max(1, r.height);
    canvas.width = Math.round(ed.cssW * ed.dpr);
    canvas.height = Math.round(ed.cssH * ed.dpr);
    if (first) fitView();
    else {
      ed.view.x += (ed.cssW - oldW) / 2;
      ed.view.y += (ed.cssH - oldH) / 2;
    }
    updateQuality();
    requestRender();
  };
  new ResizeObserver(resize).observe(wrap);
  resize();
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('lostpointercapture', (e) => { if (pointers.has(e.pointerId)) onUp(e); });
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !isTyping(e)) ed.spaceDown = true; });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') ed.spaceDown = false; });

  on('project', (o) => {
    cancelAllPointers();
    if (!o || !o.keepView) { clearCaches(); fitView(); }
    else sweepCaches(app.project);
    requestRender();
  });
  ['changed', 'selection', 'frame', 'mode', 'tool', 'settings', 'layers', 'parts'].forEach((ev) => on(ev, () => requestRender()));
  on('mode', () => cancelAllPointers());
}

export const isTyping = (e) => {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
};

export { checkpoint, transformBBox };
