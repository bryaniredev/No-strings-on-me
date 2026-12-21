// Left tool palette + contextual options bar.
import { app, emit, on, activeLayer, activePart, changed } from './app.js';
import { TOOLS, getTool } from './tools/index.js';
import { icon } from './icons.js';
import {
  h, colorControl, paletteControl, sliderControl, toggleControl, segControl, iconBtn, toast,
} from './ui.js';
import { flipContent, centerContent } from './tools/draw.js';
import { centerPivot, makeWheel, setMouthView } from './tools/rig.js';
import { curve } from './tools/curve.js';
import { eyesTool } from './tools/eyestool.js';
import { browsTool } from './tools/browstool.js';
import { lookAhead, browsNeutral } from './panels.js';
import { requestRender } from './editor.js';
import { importImagePicker, removeBackgroundDialog } from './imageio.js';
import { MOUTH_STYLES } from './mouth.js';
import { checkpoint } from './history.js';
import { setKey } from './anim.js';
import { getPose } from './scene.js';
import { currentFrame } from './app.js';
import { addPart } from './panels.js';

// Which way a mouth faces: the front view, or a side view looking left / right.
export const MOUTH_VIEWS = [
  { value: 'front', label: 'Front', title: 'The character faces you' },
  { value: 'left', label: '◀ Side', title: 'Side view, looking left' },
  { value: 'right', label: 'Side ▶', title: 'Side view, looking right' },
];
export const mouthViewValue = (m) => (m.view === 'side' ? (m.facing < 0 ? 'left' : 'right') : 'front');

export function setTool(id) {
  app.tools[app.mode] = id;
  emit('tool');
}

export function setMode(mode) {
  if (app.mode === mode) return;
  app.mode = mode;
  app.contentPreview = null;
  emit('mode');
}

function buildToolbar() {
  const bar = document.getElementById('toolbar');
  bar.innerHTML = '';
  const cur = app.tools[app.mode];
  for (const t of TOOLS[app.mode]) {
    const b = h('button', {
      class: `tool-btn ${t.id === getTool(app.mode, cur).id ? 'on' : ''}`,
      title: `${t.name}${t.key ? ` (${t.key.toUpperCase()})` : ''}`,
      'aria-label': t.name,
      html: icon(t.icon, 24),
      onclick: () => setTool(t.id),
    });
    bar.append(b);
  }
  if (app.mode === 'draw') {
    bar.append(h('div', { class: 'tool-sep' }));
    bar.append(h('button', { class: 'tool-btn', title: 'Import image (photo or drawing)', 'aria-label': 'Import image', html: icon('image', 24), onclick: importImagePicker }));
    bar.append(h('button', { class: 'tool-btn', title: 'New part on this layer', 'aria-label': 'New part', html: icon('plus', 24), onclick: () => addPart() }));
    bar.append(h('div', { class: 'tool-color', style: { background: app.settings.color }, title: 'Current colour' }));
  }
}

function targetLabel() {
  const layer = activeLayer();
  const part = activePart();
  if (!layer) return h('div', { class: 'ob-target' }, 'No layer selected');
  return h('div', { class: 'ob-target' }, h('b', null, layer.name), part ? ` › ${part.name}` : '');
}

const set = (k) => (v) => {
  app.settings[k] = v;
  emit('settings', k);
};

function colorRow(key = 'color', label = 'Colour') {
  return [
    colorControl(label, app.settings[key], (v) => { app.settings[key] = v; emit('settings', key); }),
    paletteControl((c) => { app.settings[key] = c; emit('settings', key); buildOptions(); }, app.settings[key]),
  ];
}

function outlineControls() {
  return [
    toggleControl('Outline', app.settings.shapeOutline, (v) => { set('shapeOutline')(v); buildOptions(); }),
    app.settings.shapeOutline ? colorControl('', app.settings.outline, set('outline')) : null,
    app.settings.shapeOutline ? sliderControl('Width', app.settings.outlineWidth, 1, 20, 0.5, set('outlineWidth')) : null,
  ];
}

function sep() { return h('div', { class: 'ob-sep' }); }

function buildOptions() {
  const bar = document.getElementById('optionsbar');
  bar.innerHTML = '';
  const tool = getTool(app.mode, app.tools[app.mode]);
  const s = app.settings;
  const add = (...els) => els.flat().forEach((e) => e && bar.append(e));
  add(targetLabel());
  const id = tool && tool.id;
  if (app.mode === 'draw') {
    if (id === 'brush') add(colorRow(), sep(), sliderControl('Size', s.size, 1, 80, 0.5, set('size')), sliderControl('Smooth', s.smoothing, 0, 1, 0.05, set('smoothing'), (v) => `${Math.round(v * 100)}%`), toggleControl('Pencil pressure', s.pressure, set('pressure')));
    else if (id === 'shape') add(colorRow('color', 'Fill'), sep(), outlineControls(), h('span', { class: 'ob-tip' }, 'Draw a closed shape — it fills in like cut paper'));
    else if (id === 'curve') {
      const cs = curve.s;
      if (cs) {
        // editing controls first so they stay visible on a narrow screen
        add(h('button', { class: 'btn small primary', onclick: () => curve.finish() }, 'Done'));
        if (cs.sel != null) {
          const type = cs.types[cs.sel] === 'smooth' ? 'smooth' : 'sharp';
          add(segControl([{ value: 'sharp', label: 'Sharp' }, { value: 'smooth', label: 'Curved' }], type, (v) => curve.setPointType(v)),
            h('button', { class: 'btn small', onclick: () => curve.deletePoint() }, 'Delete point'));
        }
        add(h('button', { class: 'btn small', onclick: () => curve.setClosed(!cs.item.closed) }, cs.item.closed ? 'Open shape' : 'Close shape'), sep());
      }
      add(colorRow(), sep(), sliderControl('Line', s.size, 1, 80, 0.5, set('size')),
        toggleControl('Fill closed shapes', s.curveFill, (v) => { set('curveFill')(v); buildOptions(); }),
        s.curveFill ? outlineControls() : null,
        cs ? null : h('span', { class: 'ob-tip' }, 'Tap = sharp point · drag = curved point · tap the first point to close · tap the last point again to finish'));
    }
    else if (id === 'rect' || id === 'ellipse') add(colorRow('color', 'Fill'), sep(), outlineControls());
    else if (id === 'line') add(colorRow(), sep(), sliderControl('Width', s.size, 1, 80, 0.5, set('size')));
    else if (id === 'eraser') add(sliderControl('Size', s.eraserSize, 2, 200, 1, set('eraserSize')), toggleControl('Pencil pressure', s.pressure, set('pressure')), h('span', { class: 'ob-tip' }, 'Erases only the selected part'));
    else if (id === 'picker') add(colorControl('Colour', s.color, set('color')), h('span', { class: 'ob-tip' }, 'Tap anywhere on the stage to pick a colour'));
    else if (id === 'transform') {
      add(segControl([{ value: 'part', label: 'Selected part' }, { value: 'layer', label: 'Whole layer' }], s.transformTarget, (v) => { set('transformTarget')(v); requestRender(); }),
        h('button', { class: 'btn small', onclick: () => flipContent(true), html: `${icon('flip', 18)}Flip` }),
        h('button', { class: 'btn small', onclick: () => centerContent() }, 'Centre on stage'),
        h('span', { class: 'ob-tip' }, 'Drag to move · corners to resize · top handle to rotate'));
    }
    const part = activePart();
    if (part && part.items.some((it) => it.type === 'image')) {
      add(sep(), h('button', { class: 'btn small', onclick: removeBackgroundDialog, html: `${icon('wand', 18)}Remove background` }));
    }
    add(sep(), toggleControl('Dim other layers', s.dimOthers, (v) => { set('dimOthers')(v); requestRender(); }));
    if (app.penSeen) add(toggleControl('Finger draws too', s.fingerDraws, set('fingerDraws')));
  } else if (app.mode === 'rig') {
    if (id === 'select') add(h('span', { class: 'ob-tip' }, 'Tap a part to select it. Set its parent, spin and mouth in the panel →'));
    if (id === 'cut') {
      add(segControl([
        { value: 'free', label: 'Lasso', icon: 'blob' },
        { value: 'ellipse', label: 'Circle (wheels)', icon: 'wheel' },
        { value: 'rect', label: 'Box', icon: 'rect' },
      ], s.cutShape, set('cutShape')),
      toggleControl('Remove from original', s.cutErase, set('cutErase')),
      h('span', { class: 'ob-tip' }, 'Draw around an arm, leg, head or wheel to make it a moving part'));
    }
    if (id === 'pivot') {
      const part = activePart();
      add(part ? h('button', { class: 'btn small', onclick: () => centerPivot(part) }, 'Centre joint') : null,
        h('span', { class: 'ob-tip' }, 'Drag the dots to where each part bends (shoulder, hip, neck, wheel centre)'));
    }
    if (id === 'mouth') {
      const part = activePart();
      const m = part && part.mouth;
      if (m) {
        const upd = (k) => (v) => { m[k] = v; changed('mouth'); requestRender(); };
        add(segControl(MOUTH_VIEWS, mouthViewValue(m), (v) => { setMouthView(part, v === 'front' ? 'front' : 'side', v === 'left' ? -1 : 1); buildOptions(); }),
          sep(),
          segControl(MOUTH_STYLES.map((st) => ({ value: st.id, label: st.name })), m.style, upd('style')),
          colorControl('Lines', m.line, upd('line')),
          colorControl('Inside', m.inner, upd('inner')),
          toggleControl('Skin patch', m.patchOn, (v) => { upd('patchOn')(v); buildOptions(); }),
          m.patchOn ? colorControl('', m.patch, upd('patch')) : null,
          sliderControl('Tilt', m.rot || 0, -45, 45, 1, upd('rot'), (v) => `${v}°`));
      } else add(h('span', { class: 'ob-tip' }, 'Tap the face where the mouth should go (for a face drawn from the side, tap near the front edge). Then add a voice in the timeline (mic button) for automatic lip-sync.'));
    }
    if (id === 'eyes') {
      const sel = eyesTool.selected();
      if (sel) {
        add(h('button', { class: 'btn small danger', onclick: () => eyesTool.removeSelected() }, 'Remove this eye'),
          sliderControl('Pupil size', sel.part.eyes.pupilScale, 0.4, 2, 0.05, (v) => { sel.part.eyes.pupilScale = v; changed('eyes'); requestRender(); }, (v) => `${Math.round(v * 100)}%`),
          sep());
      }
      add(h('span', { class: 'ob-tip' }, 'Tap the white of each eye: it will blink and can look around. No eye whites? Tap where an eye should go.'));
    }
    if (id === 'brows') {
      const part = activePart();
      const sel = browsTool.selected();
      const bp = sel ? sel.part : part;
      if (part && part.eyes && part.eyes.list.length) {
        add(h('button', { class: 'btn small primary', onclick: () => browsTool.addAboveEyes(part) }, 'Add above the eyes'));
      }
      if (sel) add(h('button', { class: 'btn small danger', onclick: () => browsTool.removeSelected() }, 'Remove this eyebrow'));
      if (bp && bp.brows && bp.brows.list.some((b) => b.kind === 'made')) {
        add(sliderControl('Thickness', bp.brows.weight, 0.06, 0.4, 0.01, (v) => { bp.brows.weight = v; changed('brows'); requestRender(); }, (v) => `${Math.round(v * 100)}%`),
          colorControl('Colour', bp.brows.color, (v) => { bp.brows.color = v; changed('brows'); requestRender(); }));
      }
      add(sep(), h('span', { class: 'ob-tip' }, 'Tap each eyebrow you drew to make it movable, or tap the face where one should go. Drag to move; drag an end to tilt.'));
    }
    add(sep(), toggleControl('Dim other layers', s.dimOthers, (v) => { set('dimOthers')(v); requestRender(); }));
  } else if (app.mode === 'animate') {
    const L = activeLayer();
    const eyed = L && L.parts.find((q) => q.eyes && q.eyes.list.length);
    const browed = L && L.parts.find((q) => q.brows && q.brows.list.length);
    add(segControl([
      { value: 'auto', label: 'Auto', icon: 'auto', title: 'Limbs rotate at their joints, the body moves the whole character' },
      { value: 'rotate', label: 'Rotate', icon: 'rotate' },
      { value: 'move', label: 'Move', icon: 'move' },
      { value: 'scale', label: 'Squash', icon: 'scale' },
      { value: 'ik', label: 'Reach (IK)', icon: 'ik', title: 'Drag a hand or foot and the whole limb follows' },
      { value: 'look', label: 'Look', icon: 'look', title: 'Drag anywhere: the eyes look at that spot' },
      { value: 'brows', label: 'Brows', icon: 'brows', title: 'Drag anywhere: up/down raises or lowers the eyebrows, right furrows, left looks worried' },
    ], s.puppetMode, (v) => {
      set('puppetMode')(v);
      requestRender();
      if (v === 'brows') toast('Drag up or down to raise or lower the eyebrows, right to furrow, left to look worried.', 4000);
    }),
    eyed ? h('button', { class: 'btn small', onclick: () => lookAhead(eyed) }, 'Look ahead') : null,
    browed ? h('button', { class: 'btn small', onclick: () => browsNeutral(browed) }, 'Relax brows') : null,
    sep(),
    toggleControl('Joints', s.showJoints, (v) => { set('showJoints')(v); requestRender(); }),
    toggleControl('Onion skin', s.onion, (v) => { set('onion')(v); requestRender(); }, 'onion'),
    sep(),
    h('button', { class: 'btn small', onclick: flipLayer, html: `${icon('flip', 18)}Turn around` }),
    h('button', { class: 'btn small', onclick: restPose }, 'Reset pose'));
  }
}

// Mirror the selected character (keyed, so it can turn around mid-scene).
function flipLayer() {
  const layer = activeLayer();
  if (!layer) return;
  checkpoint();
  const f = currentFrame();
  const pose = { ...getPose(layer, f, {}) };
  pose.sx = -pose.sx;
  setKey(layer, app.frame, pose);
  changed('keys');
  emit('keys');
}

function restPose() {
  const layer = activeLayer();
  if (!layer) return;
  checkpoint();
  for (const part of layer.parts) {
    if (part.keys.length || part.base.rot || part.base.x || part.base.y) setKey(part, app.frame, { x: 0, y: 0, rot: 0, sx: 1, sy: 1 });
  }
  changed('keys');
  emit('keys');
}

export function initToolbar() {
  buildToolbar();
  buildOptions();
  on('mode', () => { buildToolbar(); buildOptions(); });
  on('tool', () => { buildToolbar(); buildOptions(); });
  on('selection', buildOptions);
  on('parts', buildOptions);
  on('curve', buildOptions);
  on('eyes', buildOptions);
  on('brows', buildOptions);
  on('project', () => { buildToolbar(); buildOptions(); });
  on('pen', buildOptions);
  on('settings', (k) => {
    if (k === 'color') {
      const sw = document.querySelector('.tool-color');
      if (sw) sw.style.background = app.settings.color;
      const ci = document.querySelector('#optionsbar .color-input');
      if (ci && app.tools.draw !== 'transform') ci.value = app.settings.color;
      document.querySelectorAll('#optionsbar .swatch').forEach((x) => x.classList.toggle('on', x.title.toLowerCase() === app.settings.color.toLowerCase()));
    }
  });
  void makeWheel;
  void iconBtn;
}
