// Project data model. Everything here is plain JSON so it can be saved, undone and cloned.
//
// Project { id, name, width, height, fps, frames, background, layers[], audio[], assets{} }
// Layer   { id, name, visible, locked, opacity, origin{x,y}, base pose, keys[], parts[] }
//           parts are in draw order (index 0 = furthest back)
// Part    { id, name, parentId, pivot{x,y}, items[], clips[], visible, base pose, keys[],
//           spin{mode,speed,radius}|null, mouth{...}|null, eyes{...}|null (see eyes.js), brows{...}|null (see brows.js),
//           v (content version) }
// Items live in "rest space" (the layer's un-posed coordinates, the same as stage coordinates
// when nothing is animated):
//   stroke { type:'stroke', pts:[x,y,p,...], color, w, pr (pressure), erase? }
//   path   { type:'path', pts:[x,y,...], closed, smooth, fill, stroke, sw, erase?, cutId? }
//          with bez:true, pts holds 6 numbers per point: [inX, inY, x, y, outX, outY] (cubic Bézier)
//   image  { type:'image', asset, x, y, w, h, m? }
import {
  ident, mul, apply, det, matAngle, transformPts, ptsBBox, bboxUnion, bboxIntersect,
  transformBBox, applyVec,
} from './geom.js';
import { transformEyes, normalizeEyes } from './eyes.js';
import { transformBrows, normalizeBrows } from './brows.js';

const SESSION = Math.random().toString(36).slice(2, 7);
let vCounter = 0;
export const nextV = () => `${SESSION}.${++vCounter}`;
let idCounter = 0;
export const uid = (prefix = 'id') =>
  `${prefix}${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const pose0 = () => ({ x: 0, y: 0, rot: 0, sx: 1, sy: 1 });
export const deepClone = (o) => JSON.parse(JSON.stringify(o));

export function createProject(opts = {}) {
  return {
    format: 'no-strings-on-me',
    version: 1,
    id: uid('prj'),
    name: opts.name || 'Untitled cartoon',
    width: opts.width || 1280,
    height: opts.height || 720,
    fps: opts.fps || 24,
    frames: opts.frames || 24 * 10,
    background: opts.background || '#bfe3ff',
    layers: [],
    audio: [],
    assets: {},
  };
}

export function createLayer(project, name) {
  return {
    id: uid('L'),
    name: name || `Layer ${project ? project.layers.length + 1 : 1}`,
    visible: true,
    locked: false,
    opacity: 1,
    origin: { x: project ? project.width / 2 : 640, y: project ? project.height / 2 : 360 },
    originSet: false,
    base: pose0(),
    keys: [],
    parts: [],
  };
}

export function createPart(name, parentId = null) {
  return {
    id: uid('P'),
    name: name || 'Part',
    parentId,
    pivot: { x: 0, y: 0 },
    pivotSet: false,
    items: [],
    clips: [],
    visible: true,
    base: pose0(),
    keys: [],
    spin: null,
    mouth: null,
    eyes: null,
    brows: null,
    v: nextV(),
  };
}

export const findLayer = (project, id) => project.layers.find((l) => l.id === id) || null;
export const findPart = (layer, id) => (layer ? layer.parts.find((p) => p.id === id) || null : null);

export function findPartAnywhere(project, partId) {
  for (const layer of project.layers) {
    const part = layer.parts.find((p) => p.id === partId);
    if (part) return { layer, part };
  }
  return null;
}

export function isDescendant(layer, ancestorId, id) {
  let guard = 0;
  let p = findPart(layer, id);
  while (p && p.parentId && guard++ < 1000) {
    if (p.parentId === ancestorId) return true;
    p = findPart(layer, p.parentId);
  }
  return false;
}

export function partDepth(layer, part) {
  let d = 0, p = part, guard = 0;
  while (p && p.parentId && guard++ < 100) {
    p = findPart(layer, p.parentId);
    if (p) d++;
  }
  return d;
}

export const touchPart = (part) => { part.v = nextV(); };

// ---------- bounding boxes ----------
export function itemBBox(it) {
  if (it.type === 'stroke') return ptsBBox(it.pts, 3, (it.w || 1) / 2 + 1);
  if (it.type === 'path') return ptsBBox(it.pts, 2, (it.stroke ? it.sw || 0 : 0) / 2 + 1);
  if (it.type === 'image') return transformBBox(it.m || ident(), { x: it.x, y: it.y, w: it.w, h: it.h });
  return null;
}

const bboxCache = new WeakMap();
// Rest-space bounding box of everything visible in a part (clips applied).
export function partBBox(part) {
  const c = bboxCache.get(part);
  if (c && c.v === part.v) return c.bb;
  let bb = null;
  for (const it of part.items) if (!it.erase) bb = bboxUnion(bb, itemBBox(it));
  if (bb && part.clips) for (const cl of part.clips) bb = bboxIntersect(bb, ptsBBox(cl, 2, 2));
  bboxCache.set(part, { v: part.v, bb });
  return bb;
}

export function layerBBox(layer) {
  let bb = null;
  for (const p of layer.parts) bb = bboxUnion(bb, partBBox(p));
  return bb;
}

export function autoRadius(part) {
  const bb = partBBox(part);
  return bb ? Math.max(4, Math.min(bb.w, bb.h) / 2) : 20;
}

// Put the pivot of a part that the user has not positioned at the centre of its content.
export function autoPivot(part) {
  if (part.pivotSet) return;
  const bb = partBBox(part);
  if (bb) part.pivot = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
}

export function autoOrigin(layer) {
  if (layer.originSet) return;
  const bb = layerBBox(layer);
  if (bb) layer.origin = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
}

// ---------- geometry transforms (rest space) ----------
export function transformItem(it, m) {
  const s = Math.sqrt(Math.abs(det(m)));
  if (it.type === 'stroke') {
    it.pts = transformPts(m, it.pts, 3);
    it.w *= s;
  } else if (it.type === 'path') {
    it.pts = transformPts(m, it.pts, 2);
    if (it.sw) it.sw *= s;
  } else if (it.type === 'image') {
    it.m = mul(m, it.m || ident());
  }
}

export function transformMouth(mouth, m) {
  const s = Math.sqrt(Math.abs(det(m)));
  const [x, y] = apply(m, mouth.x, mouth.y);
  mouth.x = x;
  mouth.y = y;
  mouth.w *= s;
  mouth.h *= s;
  const a = matAngle(m);
  mouth.rot = det(m) < 0 ? a - (mouth.rot || 0) + 180 : (mouth.rot || 0) + a;
  mouth.rot = ((mouth.rot % 360) + 540) % 360 - 180;
  if (det(m) < 0 && mouth.view === 'side') mouth.facing = (mouth.facing || 1) < 0 ? 1 : -1; // mirrored: looks the other way
}

export function transformPartGeometry(part, m, { keys = false } = {}) {
  for (const it of part.items) transformItem(it, m);
  part.clips = (part.clips || []).map((c) => transformPts(m, c, 2));
  const [px, py] = apply(m, part.pivot.x, part.pivot.y);
  part.pivot = { x: px, y: py };
  if (part.mouth) transformMouth(part.mouth, m);
  if (part.eyes) transformEyes(part.eyes, m);
  if (part.brows) transformBrows(part.brows, m, transformItem);
  if (keys) {
    const mirror = det(m) < 0;
    const fix = (k) => {
      const [x, y] = applyVec(m, k.x, k.y);
      k.x = x;
      k.y = y;
      if (mirror) k.rot = -k.rot;
    };
    part.keys.forEach(fix);
    fix(part.base);
  }
  touchPart(part);
}

export function transformLayerGeometry(layer, m) {
  for (const part of layer.parts) transformPartGeometry(part, m, { keys: true });
  const [ox, oy] = apply(m, layer.origin.x, layer.origin.y);
  layer.origin = { x: ox, y: oy };
}

// ---------- cloning ----------
export function cloneLayer(layer) {
  const L = deepClone(layer);
  L.id = uid('L');
  const map = {};
  for (const p of L.parts) map[p.id] = uid('P');
  for (const p of L.parts) {
    p.id = map[p.id];
    if (p.parentId) p.parentId = map[p.parentId] || null;
    for (const it of p.items) if (it.cutId && map[it.cutId]) it.cutId = map[it.cutId];
    if (p.eyes) {
      // a copy is a new character: its own gaze track and its own blink timing
      p.eyes.id = uid('E');
      p.eyes.seed = Math.floor(Math.random() * 1e9);
    }
    if (p.brows) p.brows.id = uid('B'); // and its own brow track
    p.v = nextV();
  }
  return L;
}

export function assetIdsOfLayer(layer) {
  const ids = new Set();
  for (const p of layer.parts) for (const it of p.items) if (it.type === 'image') ids.add(it.asset);
  return ids;
}

// Make sure a loaded project has every field the editor expects.
export function normalizeProject(p) {
  const d = createProject();
  for (const k of Object.keys(d)) if (p[k] === undefined) p[k] = d[k];
  p.assets = p.assets || {};
  p.audio = p.audio || [];
  for (const L of p.layers) {
    L.base = L.base || pose0();
    L.keys = L.keys || [];
    L.origin = L.origin || { x: p.width / 2, y: p.height / 2 };
    if (L.opacity === undefined) L.opacity = 1;
    if (L.visible === undefined) L.visible = true;
    L.parts = L.parts || [];
    for (const P of L.parts) {
      P.items = P.items || [];
      P.clips = P.clips || [];
      P.keys = P.keys || [];
      P.base = P.base || pose0();
      P.pivot = P.pivot || { x: 0, y: 0 };
      if (P.visible === undefined) P.visible = true;
      if (P.eyes) normalizeEyes(P.eyes);
      if (P.brows) normalizeBrows(P.brows);
      P.v = nextV();
    }
  }
  // drop assets nothing uses any more (e.g. the original after "Remove background")
  const used = new Set(p.audio.map((c) => c.asset));
  for (const L of p.layers) for (const P of L.parts) for (const it of P.items) if (it.asset) used.add(it.asset);
  for (const id of Object.keys(p.assets)) if (!used.has(id)) delete p.assets[id];
  return p;
}
