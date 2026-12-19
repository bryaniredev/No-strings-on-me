// Global editor state + a tiny event bus.
import { findLayer, findPart } from './model.js';

export const app = {
  project: null,
  mode: 'draw', // draw | rig | animate
  tools: { draw: 'brush', rig: 'cut', animate: 'puppet' },
  activeLayerId: null,
  activePartId: null,
  selectedClipId: null,
  selKeys: new Set(), // "objId|frame"
  frame: 0, // integer frame shown when paused
  frameF: 0, // fractional frame while playing
  playing: false,
  recording: false,
  countdown: 0,
  overrides: new Map(), // live poses while dragging: objId -> pose
  penSeen: false,
  settings: {
    color: '#f4c79a',
    outline: '#1a1a1a',
    outlineWidth: 4,
    shapeOutline: true,
    curveFill: true,
    size: 8,
    smoothing: 0.45,
    pressure: true,
    eraserSize: 30,
    cutShape: 'free',
    cutErase: true,
    puppetMode: 'auto',
    ikChain: 3,
    onion: false,
    recSpeed: 1,
    countdown: true,
    loop: false,
    transformTarget: 'part',
    dimOthers: false,
    fingerDraws: true,
    showJoints: true,
  },
};

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, data) {
  const set = listeners.get(evt);
  if (set) for (const fn of [...set]) fn(data);
  if (evt !== '*') {
    const all = listeners.get('*');
    if (all) for (const fn of [...all]) fn(evt, data);
  }
}

export const activeLayer = () => (app.project ? findLayer(app.project, app.activeLayerId) : null);
export const activePart = () => findPart(activeLayer(), app.activePartId);
export const currentFrame = () => (app.playing ? app.frameF : app.frame);

export function selectLayer(id, partId) {
  const layer = app.project && findLayer(app.project, id);
  app.activeLayerId = layer ? layer.id : null;
  if (partId !== undefined) app.activePartId = partId;
  if (!layer || !findPart(layer, app.activePartId)) {
    app.activePartId = layer && layer.parts.length ? layer.parts[0].id : null;
  }
  emit('selection');
}

export function selectPart(layerId, partId) {
  app.activeLayerId = layerId;
  app.activePartId = partId;
  emit('selection');
}

// Called after undo/load to make sure the selection still points at real things.
export function fixSelection() {
  const p = app.project;
  if (!p) return;
  let layer = findLayer(p, app.activeLayerId);
  if (!layer) layer = p.layers[p.layers.length - 1] || null;
  app.activeLayerId = layer ? layer.id : null;
  if (!layer || !findPart(layer, app.activePartId)) app.activePartId = layer && layer.parts.length ? layer.parts[layer.parts.length - 1].id : null;
  if (app.selectedClipId && !p.audio.find((c) => c.id === app.selectedClipId)) app.selectedClipId = null;
  app.frame = Math.min(app.frame, Math.max(0, p.frames - 1));
}

let dirtyTimer = null;
// Mark the project as modified (triggers autosave + UI refresh of the given area).
export function changed(what = 'doc') {
  emit('changed', what);
  clearTimeout(dirtyTimer);
  dirtyTimer = setTimeout(() => emit('autosave'), 1500);
}
