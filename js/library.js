// Asset library: reusable characters / props saved across projects, plus built-in samples.
import { app, emit, selectLayer, changed } from './app.js';
import { cloneLayer, deepClone, assetIdsOfLayer, uid, layerBBox, transformLayerGeometry } from './model.js';
import { checkpoint } from './history.js';
import { saveLibraryItem, listLibrary, deleteLibraryItem } from './storage.js';
import { h, modal, toast, confirmDialog } from './ui.js';
import { renderFrameTo } from './render.js';
import { translateM } from './geom.js';
import { SAMPLES } from './samples.js';

export function layerThumb(project, layer, w = 240, hgt = 150) {
  const bb = layerBBox(layer);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  if (!bb) return c.toDataURL('image/png');
  const pad = Math.max(bb.w, bb.h) * 0.06;
  renderFrameTo(c, project, 0, {
    transparent: true,
    rest: true,
    onlyLayerIds: new Set([layer.id]),
    srcX: bb.x - pad, srcY: bb.y - pad, srcW: bb.w + pad * 2, srcH: bb.h + pad * 2,
  });
  const url = c.toDataURL('image/png');
  c.width = c.height = 0;
  return url;
}

export async function saveLayerToLibrary(layer) {
  const p = app.project;
  const assets = {};
  for (const id of assetIdsOfLayer(layer)) if (p.assets[id]) assets[id] = p.assets[id];
  const item = {
    id: uid('lib'),
    name: layer.name,
    created: Date.now(),
    thumb: layerThumb(p, layer),
    layer: deepClone(layer),
    assets,
  };
  try {
    await saveLibraryItem(item);
    toast(`"${layer.name}" saved to your library.`);
  } catch (e) {
    toast('Could not save to the library (storage full?).');
  }
}

export function insertLayerTemplate(template, assets = {}, name) {
  const p = app.project;
  checkpoint();
  Object.assign(p.assets, assets);
  const L = cloneLayer(template);
  // "Car (rolling wheels)" → "Car", and "Car 2" if there already is one
  const base = (name || L.name).replace(/\s*\(.*\)\s*$/, '') || 'Layer';
  const taken = new Set(p.layers.map((l) => l.name));
  let nm = base;
  for (let i = 2; taken.has(nm); i++) nm = `${base} ${i}`;
  L.name = nm;
  L.keys = [];
  L.base = { x: 0, y: 0, rot: 0, sx: 1, sy: 1 };
  for (const part of L.parts) { part.keys = []; }
  // centre it on the stage
  const bb = layerBBox(L);
  if (bb) {
    const dx = p.width / 2 - (bb.x + bb.w / 2);
    const dy = p.height / 2 - (bb.y + bb.h / 2);
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      // keep things that sit on the ground (bottom of stage) where they are vertically
      transformLayerGeometry(L, translateM(dx, bb.y + bb.h > p.height * 0.7 ? 0 : dy));
    }
  }
  p.layers.push(L);
  selectLayer(L.id);
  changed('layers');
  emit('layers');
  return L;
}

export async function openLibrary() {
  let items = [];
  try { items = await listLibrary(); } catch (e) { items = []; }
  const grid = h('div', { class: 'grid-cards' });
  const m = modal({ title: 'Library', body: h('div', null, h('p', null, 'Tap something to add it to your scene as a new layer. Save your own characters from the Layers panel (⋯ → Save to library).'), grid), wide: true });
  for (const s of SAMPLES) {
    const sample = s.build(app.project);
    grid.append(h('button', {
      class: 'card',
      onclick: () => {
        insertLayerTemplate(sample.layer, sample.assets || {}, s.name);
        m.close();
        toast(`Added "${s.name}". ${s.tip || ''}`, 3500);
      },
    }, h('img', { src: s.thumb ? s.thumb() : sampleThumb(sample), alt: s.name }), h('div', { class: 'card-title' }, s.name), h('div', { class: 'card-sub' }, h('span', null, 'Built-in'))));
  }
  for (const it of items) {
    const del = h('button', {
      class: 'btn small danger',
      onclick: async (e) => {
        e.stopPropagation();
        if (!(await confirmDialog('Delete from library?', `"${it.name}" will be removed from the library.`, 'Delete', true))) return;
        await deleteLibraryItem(it.id);
        card.remove();
      },
    }, 'Delete');
    const card = h('button', {
      class: 'card',
      onclick: () => {
        insertLayerTemplate(it.layer, it.assets || {}, it.name);
        m.close();
      },
    }, h('img', { src: it.thumb, alt: it.name }), h('div', { class: 'card-title' }, it.name), h('div', { class: 'card-sub' }, h('span', null, 'Saved'), del));
    grid.append(card);
  }
}

function sampleThumb(sample) {
  const fake = { ...app.project, layers: [sample.layer], assets: { ...app.project.assets, ...(sample.assets || {}) } };
  return layerThumb(fake, sample.layer);
}
