// Importing images (photos, scanned drawings) and removing plain backgrounds.
import { app, emit, activeLayer, activePart, selectPart, changed } from './app.js';
import { createLayer, createPart, uid } from './model.js';
import { checkpoint } from './history.js';
import { readFileAsDataURL } from './storage.js';
import { contentChanged, requestRender } from './editor.js';
import { h, modal, toast, sliderControl } from './ui.js';
import { getImage } from './render.js';

const MAX_DIM = 2048;

function loadImg(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Could not read that image.'));
    img.src = src;
  });
}

function hasTransparency(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  const step = Math.max(4, Math.floor((w * h) / 40000)) * 4;
  for (let i = 3; i < d.length; i += step) if (d[i] < 250) return true;
  return false;
}

export function importImagePicker() {
  const input = document.getElementById('file-image');
  input.value = '';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      await importImageFile(file);
    } catch (e) {
      toast(e.message || 'Could not import that image.');
    }
  };
  input.click();
}

export async function importImageFile(file) {
  const src = await readFileAsDataURL(file);
  const img = await loadImg(src);
  let w = img.naturalWidth, hgt = img.naturalHeight;
  const s = Math.min(1, MAX_DIM / Math.max(w, hgt));
  w = Math.max(1, Math.round(w * s));
  hgt = Math.max(1, Math.round(hgt * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, hgt);
  const alpha = hasTransparency(ctx, w, hgt);
  const plain = !alpha && plainBorder(ctx, w, hgt);
  const data = alpha || /png|gif|webp/.test(file.type) ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
  c.width = c.height = 0;
  const name = (file.name || 'Image').replace(/\.[^.]+$/, '').slice(0, 40) || 'Image';
  addImageLayer(data, w, hgt, name, plain);
  if (plain) offerBackgroundRemoval();
}

// True when the picture's edge is (nearly) one flat colour: a drawing on paper, a cut-out on white, etc.
function plainBorder(ctx, w, hgt) {
  const d = ctx.getImageData(0, 0, w, hgt).data;
  const px = [];
  const n = 48;
  for (let k = 0; k < n; k++) {
    const x = Math.min(w - 1, Math.round((k / (n - 1)) * (w - 1)));
    const y = Math.min(hgt - 1, Math.round((k / (n - 1)) * (hgt - 1)));
    px.push(x, x + (hgt - 1) * w, y * w, y * w + w - 1);
  }
  const ch = (i, k) => d[i * 4 + k];
  const med = [0, 1, 2].map((k) => px.map((i) => ch(i, k)).sort((a, b) => a - b)[px.length >> 1]);
  let near = 0;
  for (const i of px) {
    const dr = ch(i, 0) - med[0], dg = ch(i, 1) - med[1], db = ch(i, 2) - med[2];
    if (dr * dr + dg * dg + db * db < 40 * 40) near++;
  }
  return near / px.length > 0.85;
}

function offerBackgroundRemoval() {
  modal({
    title: 'Plain background found',
    body: h('p', null, 'This picture seems to sit on a plain background (like white paper). Remove it so only the character or object shows?'),
    buttons: [
      { label: 'Keep it' },
      { label: 'Remove background', primary: true, onClick: () => { setTimeout(removeBackgroundDialog, 0); } },
    ],
  });
}

export function addImageLayer(data, w, hgt, name, quiet = false) {
  const p = app.project;
  const assetId = uid('img');
  p.assets[assetId] = { type: 'image', data, w, h: hgt };
  checkpoint();
  let layer = activeLayer();
  const reuse = layer && !layer.locked && layer.parts.every((q) => !q.items.length);
  if (!reuse) {
    layer = createLayer(p, name);
    p.layers.push(layer);
  } else layer.name = name;
  let part = layer.parts[0];
  if (!part) {
    part = createPart('Body');
    layer.parts.push(part);
  }
  const s = Math.min(1, (p.height * 0.85) / hgt, (p.width * 0.85) / w);
  const iw = w * s, ih = hgt * s;
  part.items.push({ type: 'image', asset: assetId, x: (p.width - iw) / 2, y: (p.height - ih) / 2, w: iw, h: ih });
  layer.originSet = false;
  selectPart(layer.id, part.id);
  contentChanged(layer, part);
  emit('layers');
  if (!quiet) toast('Image added. Next: Rig mode → Cut tool to make limbs movable.', 3500);
}

// Flood-fill from the edges to make a plain (white / single colour) background transparent.
function removeBg(img, tolerance) {
  const w = img.naturalWidth, hgt = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const im = ctx.getImageData(0, 0, w, hgt);
  const d = im.data;
  // reference colour: median of the border pixels
  const border = [];
  for (let x = 0; x < w; x += Math.max(1, (w / 64) | 0)) { border.push(x, x + (hgt - 1) * w); }
  for (let y = 0; y < hgt; y += Math.max(1, (hgt / 64) | 0)) { border.push(y * w, y * w + w - 1); }
  const chan = (k) => border.map((i) => d[i * 4 + k]).sort((a, b) => a - b)[border.length >> 1];
  const ref = [chan(0), chan(1), chan(2)];
  const tol2 = tolerance * tolerance;
  const close = (i) => {
    const o = i * 4;
    if (d[o + 3] < 10) return true;
    const dr = d[o] - ref[0], dg = d[o + 1] - ref[1], db = d[o + 2] - ref[2];
    return dr * dr + dg * dg + db * db <= tol2;
  };
  const seen = new Uint8Array(w * hgt);
  const stack = new Int32Array(w * hgt);
  let sp = 0;
  const push = (i) => { if (!seen[i] && close(i)) { seen[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push(x + (hgt - 1) * w); }
  for (let y = 0; y < hgt; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const i = stack[--sp];
    d[i * 4 + 3] = 0;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < hgt - 1) push(i + w);
  }
  // soften the edge: pixels next to removed ones get partial alpha
  for (let y = 1; y < hgt - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (seen[i]) continue;
      const n = seen[i - 1] + seen[i + 1] + seen[i - w] + seen[i + w];
      if (n) d[i * 4 + 3] = Math.min(d[i * 4 + 3], 255 - n * 40);
    }
  }
  ctx.putImageData(im, 0, 0);
  const url = c.toDataURL('image/png');
  c.width = c.height = 0;
  return url;
}

export function removeBackgroundDialog() {
  const layer = activeLayer();
  const part = activePart();
  if (!layer || !part) return;
  const items = part.items.filter((it) => it.type === 'image');
  if (!items.length) { toast('The selected part has no image.'); return; }
  let tol = 60;
  modal({
    title: 'Remove background',
    body: h('div', { class: 'form' },
      h('p', null, 'Makes the plain background around the picture transparent (works best on drawings or photos with a white or single-colour background).'),
      sliderControl('Tolerance', tol, 5, 160, 1, (v) => { tol = v; })),
    buttons: [
      { label: 'Cancel' },
      {
        label: 'Remove',
        primary: true,
        onClick: () => {
          const p = app.project;
          checkpoint();
          let n = 0;
          for (const it of items) {
            const img = getImage(p, it.asset);
            if (!img) continue;
            const id = uid('img');
            p.assets[id] = { ...p.assets[it.asset], data: removeBg(img, tol) };
            it.asset = id;
            n++;
          }
          if (n) {
            contentChanged(layer, part);
            changed('content');
            requestRender();
            toast('Background removed. Undo if it removed too much.');
          } else toast('Image still loading, try again in a moment.');
        },
      },
    ],
  });
}
