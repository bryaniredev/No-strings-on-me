// Side panel: Layers (Photoshop-style), Parts of the selected layer, and contextual Properties.
import {
  app, emit, on, activeLayer, activePart, selectLayer, selectPart, changed, currentFrame,
} from './app.js';
import {
  createLayer, createPart, findPart, partDepth, isDescendant, cloneLayer, partBBox, deepClone,
  transformLayerGeometry, assetIdsOfLayer, uid, layerBBox, touchPart,
} from './model.js';
import { checkpoint } from './history.js';
import { icon } from './icons.js';
import {
  h, iconBtn, popMenu, promptDialog, confirmDialog, toast, sliderControl, selectControl, segControl,
  toggleControl, numberControl, colorControl,
} from './ui.js';
import { requestRender, partWorld } from './editor.js';
import { nextPartName, makeWheel, centerPivot, setMouthView } from './tools/rig.js';
import { createMouth } from './mouth.js';
import { translateM } from './geom.js';
import { getPose } from './scene.js';
import { setKey, removeKey, keyAt, copyPose } from './anim.js';
import { importImagePicker, removeBackgroundDialog } from './imageio.js';
import { openLibrary, saveLayerToLibrary } from './library.js';
import { reanalyzeClip, deleteClip } from './voice.js';
import { setFrame } from './player.js';
import { setGazeKey, gazeNow, eyesCenter, MIN_BLINK_GAP } from './eyes.js';
import { browsNow, setBrowKey, NEUTRAL } from './brows.js';
import { browsTool, removeBrows } from './tools/browstool.js';

const layersEl = () => document.getElementById('layers-panel');
const partsEl = () => document.getElementById('parts-panel');
const propsEl = () => document.getElementById('props-panel');

// ---------------- actions ----------------
export function addLayer(name) {
  checkpoint();
  const p = app.project;
  const layer = createLayer(p, name || `Layer ${p.layers.length + 1}`);
  const part = createPart('Body');
  layer.parts.push(part);
  const idx = p.layers.findIndex((l) => l.id === app.activeLayerId);
  p.layers.splice(idx >= 0 ? idx + 1 : p.layers.length, 0, layer);
  selectPart(layer.id, part.id);
  changed('layers');
  emit('layers');
  return layer;
}

export function addPart(name) {
  const layer = activeLayer();
  if (!layer) { addLayer(); return; }
  if (layer.locked) { toast('This layer is locked.'); return; }
  checkpoint();
  const cur = activePart();
  const part = createPart(name || nextPartName(layer, 'Part'), cur ? cur.id : null);
  const idx = cur ? layer.parts.indexOf(cur) + 1 : layer.parts.length;
  layer.parts.splice(idx, 0, part);
  selectPart(layer.id, part.id);
  changed('parts');
  emit('parts');
  toast(`New part "${part.name}". Draw on it, then set its joint in Rig mode.`);
}

function moveLayer(layer, dir) {
  const L = app.project.layers;
  const i = L.indexOf(layer), j = i + dir;
  if (j < 0 || j >= L.length) return;
  checkpoint();
  [L[i], L[j]] = [L[j], L[i]];
  changed('layers');
  emit('layers');
}

export async function deleteLayer(layer) {
  if (!layer) return;
  const hasContent = layer.parts.some((q) => q.items.length);
  if (hasContent && !(await confirmDialog('Delete layer?', `"${layer.name}" and everything on it will be removed.`, 'Delete', true))) return;
  checkpoint();
  const p = app.project;
  p.layers = p.layers.filter((l) => l !== layer);
  for (const c of p.audio) if (c.speaker === layer.id) c.speaker = null;
  app.activeLayerId = null;
  selectLayer(p.layers.length ? p.layers[p.layers.length - 1].id : null);
  changed('layers');
  emit('layers');
}

function duplicateLayer(layer) {
  checkpoint();
  const L = cloneLayer(layer);
  L.name = `${layer.name} copy`;
  transformLayerGeometry(L, translateM(30, 20));
  const p = app.project;
  p.layers.splice(p.layers.indexOf(layer) + 1, 0, L);
  selectLayer(L.id);
  changed('layers');
  emit('layers');
}

async function renameLayer(layer) {
  const n = await promptDialog('Rename layer', layer.name);
  if (n) { checkpoint(); layer.name = n; changed('layers'); emit('layers'); }
}

function movePart(part, dir) {
  const layer = activeLayer();
  const P = layer.parts;
  const i = P.indexOf(part), j = i + dir;
  if (j < 0 || j >= P.length) return;
  checkpoint();
  [P[i], P[j]] = [P[j], P[i]];
  changed('parts');
  emit('parts');
}

export async function deletePart(part) {
  const layer = activeLayer();
  if (!layer || !part) return;
  if (layer.parts.length === 1 && part.items.length && !(await confirmDialog('Delete part?', `"${part.name}" is the only part on this layer.`, 'Delete', true))) return;
  checkpoint();
  for (const q of layer.parts) {
    if (q.parentId === part.id) q.parentId = part.parentId;
    // put back what this part was cut out of
    const before = q.items.length;
    q.items = q.items.filter((it) => it.cutId !== part.id);
    if (q.items.length !== before) touchPart(q);
  }
  layer.parts = layer.parts.filter((q) => q !== part);
  app.overrides.delete(part.id);
  selectPart(layer.id, part.parentId || (layer.parts[0] && layer.parts[0].id) || null);
  changed('parts');
  emit('parts');
}

// ---------------- layers panel ----------------
function renderLayers() {
  const el = layersEl();
  const p = app.project;
  el.innerHTML = '';
  const active = activeLayer();
  const addMenu = (e) => popMenu(e.currentTarget, [
    { label: 'New drawing layer', icon: 'brush', onClick: () => addLayer() },
    { label: 'Image (photo / file)…', icon: 'image', onClick: () => importImagePicker() },
    { label: 'From library…', icon: 'library', onClick: () => openLibrary() },
  ], { align: 'right' });
  el.append(h('div', { class: 'panel-head' },
    h('h3', null, 'Layers'),
    iconBtn('plus', 'Add layer', addMenu, 'small'),
    iconBtn('up', 'Move layer forward', () => active && moveLayer(active, +1), 'small'),
    iconBtn('down', 'Move layer back', () => active && moveLayer(active, -1), 'small'),
    iconBtn('copy', 'Duplicate layer', () => active && duplicateLayer(active), 'small'),
    iconBtn('trash', 'Delete layer', () => active && deleteLayer(active), 'small')));
  const list = h('div', { class: 'list' });
  if (!p.layers.length) list.append(h('div', { class: 'empty' }, 'No layers yet. Tap + to add a drawing layer, an image, or something from the library.'));
  for (const layer of [...p.layers].reverse()) {
    const row = h('div', { class: `list-row ${layer === active ? 'on' : ''} ${layer.visible ? '' : 'hidden-row'}` },
      iconBtn(layer.visible ? 'eye' : 'eyeoff', layer.visible ? 'Hide layer' : 'Show layer', (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        changed('layers');
        emit('layers');
      }),
      iconBtn(layer.locked ? 'lock' : 'unlock', layer.locked ? 'Unlock layer' : 'Lock layer', (e) => {
        e.stopPropagation();
        layer.locked = !layer.locked;
        changed('layers');
        emit('layers');
      }, layer.locked ? 'on' : ''),
      h('span', { class: 'name' }, layer.name),
      h('span', { class: 'muted' }, layer.parts.length > 1 ? `${layer.parts.length} parts` : ''),
      iconBtn('menu', 'Layer options', (e) => {
        e.stopPropagation();
        popMenu(e.currentTarget, [
          { label: 'Rename…', onClick: () => renameLayer(layer) },
          { label: 'Duplicate', icon: 'copy', onClick: () => duplicateLayer(layer) },
          { label: 'Save to library', icon: 'library', onClick: () => saveLayerToLibrary(layer) },
          '-',
          { label: 'Delete layer', icon: 'trash', danger: true, onClick: () => deleteLayer(layer) },
        ], { align: 'right' });
      }));
    row.addEventListener('click', () => selectLayer(layer.id));
    row.addEventListener('dblclick', () => renameLayer(layer));
    list.append(row);
  }
  el.append(h('div', { class: 'panel-body' }, list));
}

// ---------------- parts panel ----------------
function renderParts() {
  const el = partsEl();
  el.innerHTML = '';
  const layer = activeLayer();
  const part = activePart();
  el.append(h('div', { class: 'panel-head' },
    h('h3', null, layer ? `Parts · ${layer.name}` : 'Parts'),
    iconBtn('plus', 'New part', () => addPart(), 'small'),
    iconBtn('up', 'Draw in front', () => part && movePart(part, +1), 'small'),
    iconBtn('down', 'Draw behind', () => part && movePart(part, -1), 'small'),
    iconBtn('trash', 'Delete part', () => part && deletePart(part), 'small')));
  const list = h('div', { class: 'list' });
  if (!layer) list.append(h('div', { class: 'empty' }, 'Select a layer.'));
  else {
    if (layer.parts.length <= 1 && app.mode !== 'rig') {
      list.append(h('div', { class: 'empty' }, 'Tip: go to Rig mode and use the Cut tool to turn arms, legs, a head or wheels into movable parts.'));
    }
    for (const q of [...layer.parts].reverse()) {
      const depth = partDepth(layer, q);
      const row = h('div', { class: `list-row ${q === part ? 'on' : ''} ${q.visible ? '' : 'hidden-row'}`, style: { paddingLeft: `${6 + depth * 14}px` } },
        iconBtn(q.visible ? 'eye' : 'eyeoff', q.visible ? 'Hide part' : 'Show part', (e) => {
          e.stopPropagation();
          q.visible = !q.visible;
          changed('parts');
          emit('parts');
        }),
        h('span', { class: 'name' }, depth ? '└ ' : '', q.name),
        q.mouth ? h('span', { class: 'badge', title: 'Talks (has a mouth)', html: icon('mouth', 16) }) : null,
        q.eyes && q.eyes.list.length ? h('span', { class: 'badge', title: 'Eyes blink and look', html: icon('eyes', 16) }) : null,
        q.brows && q.brows.list.length ? h('span', { class: 'badge', title: 'Eyebrows', html: icon('brows', 16) }) : null,
        q.spin && q.spin.mode !== 'none' ? h('span', { class: 'badge', title: 'Spins', html: icon('wheel', 16) }) : null,
        q.keys.length ? h('span', { class: 'badge', title: 'Animated', html: icon('key', 16) }) : null);
      row.addEventListener('click', () => selectPart(layer.id, q.id));
      row.addEventListener('dblclick', async () => {
        const n = await promptDialog('Rename part', q.name);
        if (n) { checkpoint(); q.name = n; changed('parts'); emit('parts'); }
      });
      list.append(row);
    }
  }
  el.append(h('div', { class: 'panel-body' }, list));
}

// ---------------- properties ----------------
const QUICK_NAMES = ['Head', 'Body', 'Arm L', 'Arm R', 'Hand L', 'Hand R', 'Leg L', 'Leg R', 'Foot L', 'Foot R', 'Wheel', 'Hat'];

function partProps(layer, part) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('bones', 16), 'Part'));
  const nameIn = h('input', { type: 'text', class: 'text-input', value: part.name });
  nameIn.addEventListener('change', () => { checkpoint(); part.name = nameIn.value.trim() || part.name; changed('parts'); emit('parts'); });
  g.append(nameIn);
  if (app.mode === 'rig') {
    g.append(h('div', { class: 'prop-row wrap-chips' }, QUICK_NAMES.map((n) => h('button', {
      class: `chip ${part.name === n ? 'on' : ''}`,
      onclick: () => {
        checkpoint();
        part.name = n;
        if (n === 'Wheel' && !part.spin) makeWheel(part, false);
        changed('parts');
        emit('parts');
      },
    }, n))));
  }
  // parent
  const options = [{ value: '', label: '— none (moves the whole character) —' }].concat(
    layer.parts.filter((q) => q !== part && !isDescendant(layer, part.id, q.id)).map((q) => ({ value: q.id, label: q.name })));
  g.append(h('div', { class: 'prop-row' }, h('span', { class: 'ctl-label' }, 'Attached to'),
    selectControl(null, options, part.parentId || '', (v) => {
      checkpoint();
      part.parentId = v || null;
      changed('parts');
      emit('parts');
    })));
  if (app.mode !== 'animate') {
    g.append(h('div', { class: 'prop-row' },
      h('button', { class: 'btn small', onclick: () => centerPivot(part) }, 'Centre joint'),
      h('button', { class: 'btn small danger', onclick: () => deletePart(part) }, 'Delete part')));
    if (part.items.some((it) => it.type === 'image')) {
      g.append(h('div', { class: 'prop-row' },
        h('button', { class: 'btn small', onclick: removeBackgroundDialog, html: `${icon('wand', 16)}Remove background` })));
    }
  }
  return g;
}

function spinProps(part) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('wheel', 16), 'Spin (wheels, fans, propellers)'));
  const mode = (part.spin && part.spin.mode) || 'none';
  g.append(segControl([
    { value: 'none', label: 'Off' },
    { value: 'roll', label: 'Roll when moving' },
    { value: 'constant', label: 'Always spin' },
  ], mode, (v) => {
    checkpoint();
    if (v === 'none') part.spin = null;
    else {
      const wasOff = !part.spin;
      part.spin = { mode: v, speed: (part.spin && part.spin.speed) || 1, reverse: part.spin && part.spin.reverse };
      if (wasOff) {
        const bb = partBBox(part);
        if (bb) part.pivot = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
        part.pivotSet = true;
      }
    }
    changed('parts');
    emit('parts');
  }));
  if (part.spin && part.spin.mode === 'constant') {
    g.append(sliderControl('Turns / sec', part.spin.speed, -5, 5, 0.1, (v) => { part.spin.speed = v; changed('spin'); requestRender(); }, (v) => v.toFixed(1)));
  }
  if (part.spin && part.spin.mode === 'roll') {
    g.append(toggleControl('Reverse direction', !!part.spin.reverse, (v) => { part.spin.reverse = v; changed('spin'); requestRender(); }));
    g.append(h('p', { class: 'help-text' }, 'The wheel turns by exactly the distance the vehicle travels. Animate the vehicle moving and the wheels roll by themselves.'));
  }
  return g;
}

function mouthProps(layer, part) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('mouth', 16), 'Talking'));
  if (!part.mouth) {
    g.append(h('p', { class: 'help-text' }, 'Give this part a mouth to make the character talk. The mouth is animated automatically from any voice clip assigned to this layer.'));
    g.append(h('div', { class: 'prop-row' },
      h('button', {
        class: 'btn small primary',
        onclick: () => {
          checkpoint();
          const bb = partBBox(part);
          const cx = bb ? bb.x + bb.w / 2 : 0, cy = bb ? bb.y + bb.h * 0.7 : 0;
          part.mouth = createMouth(cx, cy, bb ? Math.max(16, bb.w * 0.3) : 60);
          app.mode = 'rig';
          app.tools.rig = 'mouth';
          emit('mode');
          changed('mouth');
          emit('parts');
          toast('Drag the mouth into place. Corners resize it.');
        },
      }, 'Add mouth here')));
  } else {
    g.append(h('div', { class: 'prop-row' },
      h('button', { class: 'btn small', onclick: () => { app.mode = 'rig'; app.tools.rig = 'mouth'; emit('mode'); } }, 'Adjust mouth'),
      h('button', { class: 'btn small danger', onclick: () => { checkpoint(); part.mouth = null; changed('mouth'); emit('parts'); } }, 'Remove')));
    const m = part.mouth;
    g.append(h('div', { class: 'prop-row' }, h('span', { class: 'ctl-label' }, 'Faces'),
      segControl([
        { value: 'front', label: 'Front' },
        { value: 'left', label: '◀ Side' },
        { value: 'right', label: 'Side ▶' },
      ], m.view === 'side' ? (m.facing < 0 ? 'left' : 'right') : 'front',
      (v) => { setMouthView(part, v === 'front' ? 'front' : 'side', v === 'left' ? -1 : 1); queueProps(); })));
    if (m.view === 'side') g.append(h('p', { class: 'help-text' }, 'Side view: the mouth opens on the edge of the face, like a jaw. Turning the character around flips it too.'));
    const clips = app.project.audio.filter((c) => c.speaker === layer.id);
    g.append(h('p', { class: 'help-text' }, clips.length
      ? `Lip-syncing to ${clips.length} voice clip${clips.length > 1 ? 's' : ''}.`
      : 'No voice yet: tap the microphone in the timeline to record one, or the note button to import audio.'));
  }
  return g;
}

// Make the eyes look straight ahead from the current frame on (a gaze key).
export function lookAhead(part) {
  const eyes = part && part.eyes;
  if (!eyes) return;
  checkpoint();
  const layer = activeLayer();
  const g = gazeNow(eyes, currentFrame(), null);
  const [mx, my] = layer ? eyesCenter(eyes, partWorld(layer, part)) : [0, 0];
  setGazeKey(eyes, app.frame, { x: g ? g.x : mx, y: g ? g.y : my, w: 0 });
  changed('keys');
  emit('keys');
  requestRender();
}

function eyesProps(layer, part) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('eyes', 16), 'Eyes'));
  const goTool = () => { app.mode = 'rig'; app.tools.rig = 'eyes'; emit('mode'); };
  const eyes = part.eyes;
  if (!eyes || !eyes.list.length) {
    g.append(h('p', { class: 'help-text' }, 'Make this character’s eyes blink by themselves and look around. Tap the white of each eye with the Eyes tool.'));
    g.append(h('div', { class: 'prop-row' }, h('button', {
      class: 'btn small primary',
      onclick: () => { goTool(); toast('Tap the white of each eye. No eye whites? Tap where an eye should go.', 4200); },
    }, 'Add eyes')));
    return g;
  }
  const redraw = () => { changed('eyes'); requestRender(); };
  g.append(h('div', { class: 'prop-row' },
    app.mode === 'rig' && app.tools.rig === 'eyes' ? null : h('button', { class: 'btn small', onclick: goTool }, 'Adjust eyes'),
    h('button', { class: 'btn small danger', onclick: () => { checkpoint(); part.eyes = null; changed('eyes'); emit('parts'); requestRender(); } }, 'Remove')));
  g.append(toggleControl('Blink by themselves', eyes.blink, (v) => { checkpoint(); eyes.blink = v; redraw(); queueProps(); }));
  if (eyes.blink) {
    g.append(sliderControl('Blink gap', eyes.gapMax, MIN_BLINK_GAP, 15, 0.5, (v) => { eyes.gapMax = v; redraw(); },
      (v) => `${MIN_BLINK_GAP}–${(+v).toFixed(1).replace('.0', '')} s`));
    g.append(h('div', { class: 'prop-row' }, h('button', {
      class: 'btn small',
      onclick: () => { checkpoint(); eyes.seed = Math.floor(Math.random() * 1e9); redraw(); toast('New random blink timing.'); },
    }, 'Shuffle blink timing')));
  }
  g.append(sliderControl('Pupil size', eyes.pupilScale, 0.4, 2, 0.05, (v) => { eyes.pupilScale = v; redraw(); }, (v) => `${Math.round(v * 100)}%`));
  const first = eyes.list[0];
  g.append(h('div', { class: 'prop-row' },
    colorControl('Pupils', first.pupil, (v) => { eyes.list.forEach((e) => { e.pupil = v; }); redraw(); }),
    colorControl('Eyelids', eyes.lid, (v) => { eyes.lid = v; redraw(); }),
    toggleControl('Shine', !!first.shine, (v) => { checkpoint(); eyes.list.forEach((e) => { e.shine = v; }); redraw(); })));
  const n = eyes.keys.length;
  g.append(h('p', { class: 'help-text' }, n
    ? `Gaze is animated (${n} key${n > 1 ? 's' : ''}). In Animate mode drag the ◎ between the eyes to change where they look.`
    : 'Looking straight ahead. In Animate mode drag the ◎ between the eyes to make them look somewhere (press Rec to perform it).'));
  if (app.mode === 'animate') {
    g.append(h('div', { class: 'prop-row' },
      h('button', { class: 'btn small', onclick: () => lookAhead(part) }, 'Look straight ahead here'),
      n ? h('button', { class: 'btn small danger', onclick: () => { checkpoint(); eyes.keys = []; changed('keys'); emit('keys'); requestRender(); } }, 'Clear gaze') : null));
  }
  return g;
}

// Put the eyebrows back to neutral at the current frame (a brow key).
export function browsNeutral(part) {
  if (!part || !part.brows) return;
  checkpoint();
  setBrowKey(part.brows, app.frame, NEUTRAL);
  changed('keys');
  emit('keys');
  requestRender();
}

const pct = (v) => `${Math.round(Math.abs(v) * 100)}%`;
export const liftLabel = (v) => (v > 0.02 ? `up ${pct(v)}` : v < -0.02 ? `down ${pct(v)}` : 'level');
export const furrowLabel = (v) => (v > 0.02 ? `angry ${pct(v)}` : v < -0.02 ? `worried ${pct(v)}` : 'relaxed');

function browsProps(layer, part) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('brows', 16), 'Eyebrows'));
  const goTool = () => { app.mode = 'rig'; app.tools.rig = 'brows'; emit('mode'); };
  const brows = part.brows;
  const hasEyes = !!(part.eyes && part.eyes.list.length);
  if (!brows || !brows.list.length) {
    g.append(h('p', { class: 'help-text' }, 'Eyebrows that move together, only when you move them: raise, lower or furrow. Tap the eyebrows you drew with the Eyebrows tool, or add ready-made ones.'));
    g.append(h('div', { class: 'prop-row' },
      hasEyes ? h('button', { class: 'btn small primary', onclick: () => browsTool.addAboveEyes(part) }, 'Add above the eyes') : null,
      h('button', {
        class: `btn small ${hasEyes ? '' : 'primary'}`,
        onclick: () => { goTool(); toast('Tap each eyebrow you drew, or tap where an eyebrow should go.', 4200); },
      }, hasEyes ? 'Use drawn eyebrows' : 'Add eyebrows')));
    return g;
  }
  const redraw = () => { changed('brows'); requestRender(); };
  g.append(h('div', { class: 'prop-row' },
    app.mode === 'rig' && app.tools.rig === 'brows' ? null : h('button', { class: 'btn small', onclick: goTool }, 'Adjust eyebrows'),
    h('button', {
      class: 'btn small danger',
      onclick: () => { checkpoint(); removeBrows(part); changed('brows'); emit('parts'); emit('brows'); requestRender(); },
    }, 'Remove')));
  if (brows.list.some((b) => b.kind === 'made')) {
    g.append(sliderControl('Thickness', brows.weight, 0.06, 0.4, 0.01, (v) => { brows.weight = v; redraw(); }, (v) => `${Math.round(v * 100)}%`));
    g.append(h('div', { class: 'prop-row' }, colorControl('Colour', brows.color, (v) => { brows.color = v; redraw(); })));
  }
  const n = brows.keys.length;
  if (app.mode === 'animate') {
    // exact values for the current frame (each change is a brow key)
    const v = browsNow(brows, currentFrame(), app.overrides);
    let armed = false;
    const setV = (patch) => {
      if (!armed) { checkpoint(); armed = true; }
      setBrowKey(brows, app.frame, { ...browsNow(brows, currentFrame(), null), ...patch });
      changed('keys');
      requestRender();
    };
    const finish = () => { armed = false; emit('keys'); };
    const raise = sliderControl('Raise', v.lift, -1, 1, 0.05, (x) => setV({ lift: x }), liftLabel);
    const furrow = sliderControl('Furrow', v.furrow, -1, 1, 0.05, (x) => setV({ furrow: x }), furrowLabel);
    for (const c of [raise, furrow]) c.querySelector('input').addEventListener('change', finish);
    g.append(raise, furrow);
    g.append(h('div', { class: 'prop-row' },
      h('button', { class: 'btn small', onclick: () => browsNeutral(part) }, 'Neutral here'),
      n ? h('button', { class: 'btn small danger', onclick: () => { checkpoint(); brows.keys = []; changed('keys'); emit('keys'); requestRender(); } }, 'Clear brow keys') : null));
  }
  g.append(h('p', { class: 'help-text' }, n
    ? `Eyebrows are animated (${n} key${n > 1 ? 's' : ''}). In Animate mode drag the brows control above the head: up and down to raise or lower, right to furrow, left for worried.`
    : 'The eyebrows stay still until you move them. In Animate mode drag the brows control above the head, or pick Brows mode and drag anywhere.'));
  return g;
}

function poseProps(layer, part) {
  const obj = part || layer;
  const f = currentFrame();
  const pose = getPose(obj, f, { overrides: app.overrides });
  const key = keyAt(obj, app.frame);
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('key', 16), `${part ? part.name : layer.name} · frame ${app.frame + 1}`));
  const write = (k, v) => {
    checkpoint();
    const np = copyPose(pose);
    if (k === 'scale') {
      np.sx = Math.sign(np.sx || 1) * Math.abs(v);
      np.sy = Math.sign(np.sy || 1) * Math.abs(v);
    } else np[k] = v;
    setKey(obj, app.frame, np);
    changed('keys');
    emit('keys');
  };
  g.append(h('div', { class: 'pose-grid' },
    numberControl('Rotate°', pose.rot, (v) => write('rot', v)),
    numberControl('Scale', Math.abs(pose.sx), (v) => write('scale', v), { step: 0.05 }),
    numberControl('Move X', pose.x, (v) => write('x', v)),
    numberControl('Move Y', pose.y, (v) => write('y', v))));
  const row = h('div', { class: 'prop-row' });
  if (key) {
    row.append(selectControl('Ease', [
      { value: 'l', label: 'Linear' }, { value: 's', label: 'Smooth' }, { value: 'i', label: 'Ease in' },
      { value: 'o', label: 'Ease out' }, { value: 'h', label: 'Hold (jump)' },
    ], key.e || 'l', (v) => { checkpoint(); key.e = v; changed('keys'); requestRender(); }));
    row.append(h('button', { class: 'btn small', onclick: () => { checkpoint(); removeKey(obj, app.frame); changed('keys'); emit('keys'); } }, 'Delete key'));
  } else {
    row.append(h('button', { class: 'btn small', onclick: () => { checkpoint(); setKey(obj, app.frame, pose); changed('keys'); emit('keys'); } }, 'Add key here'));
  }
  if (obj.keys.length) {
    row.append(h('button', {
      class: 'btn small danger',
      onclick: async () => {
        if (!(await confirmDialog('Clear animation?', `Remove all ${obj.keys.length} keys of "${part ? part.name : layer.name}"?`, 'Clear', true))) return;
        checkpoint();
        obj.base = copyPose(getPose(obj, f, {}));
        obj.keys = [];
        changed('keys');
        emit('keys');
      },
    }, 'Clear keys'));
  }
  g.append(row);
  return g;
}

function layerProps(layer) {
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('layers', 16), 'Layer'));
  const nameIn = h('input', { type: 'text', class: 'text-input', value: layer.name });
  nameIn.addEventListener('change', () => { checkpoint(); layer.name = nameIn.value.trim() || layer.name; changed('layers'); emit('layers'); });
  g.append(nameIn);
  g.append(sliderControl('Opacity', layer.opacity, 0, 1, 0.05, (v) => { layer.opacity = v; changed('layers'); requestRender(); }, (v) => `${Math.round(v * 100)}%`));
  g.append(h('div', { class: 'prop-row' },
    h('button', { class: 'btn small', onclick: () => duplicateLayer(layer), html: `${icon('copy', 16)}Duplicate` }),
    h('button', { class: 'btn small', onclick: () => saveLayerToLibrary(layer), html: `${icon('library', 16)}Save to library` })));
  return g;
}

function clipProps(clip) {
  const p = app.project;
  const g = h('div', { class: 'prop-group' }, h('h4', null, icon('mic', 16), 'Voice clip'));
  const nameIn = h('input', { type: 'text', class: 'text-input', value: clip.name });
  nameIn.addEventListener('change', () => { checkpoint(); clip.name = nameIn.value.trim() || clip.name; changed('audio'); emit('audio'); });
  g.append(nameIn);
  const speakers = p.layers.filter((l) => l.parts.some((q) => q.mouth));
  const opts = [{ value: '', label: speakers.length ? '— nobody —' : '— add a mouth to a character first —' }]
    .concat(speakers.map((l) => ({ value: l.id, label: l.name })));
  g.append(h('div', { class: 'prop-row' }, h('span', { class: 'ctl-label' }, 'Who talks'),
    selectControl(null, opts, clip.speaker || '', (v) => { checkpoint(); clip.speaker = v || null; changed('audio'); emit('audio'); requestRender(); })));
  g.append(sliderControl('Volume', clip.volume == null ? 1 : clip.volume, 0, 2, 0.05, (v) => { clip.volume = v; changed('audio'); }, (v) => `${Math.round(v * 100)}%`));
  g.append(h('div', { class: 'prop-row' },
    numberControl('Starts at frame', clip.start + 1, (v) => { checkpoint(); clip.start = Math.max(0, Math.round(v) - 1); changed('audio'); emit('audio'); }, { width: '80px' })));
  const counts = {};
  for (const c of clip.vis || '') counts[c] = (counts[c] || 0) + 1;
  const talking = (clip.vis || '').length - (counts.X || 0);
  g.append(h('p', { class: 'help-text' }, `${(clip.duration || 0).toFixed(1)} s · mouth moving on ${talking} of ${(clip.vis || '').length} frames.`));
  g.append(h('div', { class: 'prop-row' },
    h('button', { class: 'btn small', onclick: () => setFrame(clip.start) }, 'Go to start'),
    h('button', { class: 'btn small', onclick: () => reanalyzeClip(clip) }, 'Redo lip-sync'),
    h('button', { class: 'btn small danger', onclick: () => deleteClip(clip) }, 'Delete')));
  return g;
}

function renderProps() {
  const el = propsEl();
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // don't disturb typing
  el.innerHTML = '';
  el.append(h('div', { class: 'panel-head' }, h('h3', null, 'Properties')));
  const body = h('div', { class: 'panel-body props' });
  const clip = app.selectedClipId && app.project.audio.find((c) => c.id === app.selectedClipId);
  if (clip) body.append(clipProps(clip));
  const layer = activeLayer();
  const part = activePart();
  if (layer) {
    if (app.mode === 'animate') body.append(poseProps(layer, part));
    if (part) {
      body.append(partProps(layer, part));
      if (app.mode !== 'animate' || part.mouth) body.append(mouthProps(layer, part));
      if (app.mode !== 'animate' || part.eyes) body.append(eyesProps(layer, part));
      if (app.mode !== 'animate' || part.brows) body.append(browsProps(layer, part));
      if (app.mode === 'rig' || (part.spin && part.spin.mode !== 'none')) body.append(spinProps(part));
    }
    body.append(layerProps(layer));
  } else if (!clip) body.append(h('div', { class: 'empty' }, 'Nothing selected.'));
  el.append(body);
}

let propsQueued = false;
function queueProps() {
  if (propsQueued) return;
  propsQueued = true;
  requestAnimationFrame(() => { propsQueued = false; renderProps(); });
}

export function initPanels() {
  const all = () => { renderLayers(); renderParts(); queueProps(); };
  all();
  on('project', all);
  on('layers', all);
  on('parts', () => { renderLayers(); renderParts(); queueProps(); });
  on('selection', all);
  on('mode', () => { renderParts(); queueProps(); });
  on('keys', () => { renderParts(); queueProps(); });
  on('eyes', queueProps);
  on('brows', () => { renderParts(); queueProps(); });
  on('audio', queueProps);
  on('frame', () => { if (!app.playing && app.mode === 'animate') queueProps(); });
  on('play', () => { if (!app.playing) queueProps(); });
  void deepClone; void findPart; void uid; void assetIdsOfLayer; void layerBBox;
}
