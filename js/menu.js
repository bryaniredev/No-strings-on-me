// Main menu and dialogs: projects, settings, help, welcome.
import { app, emit, changed } from './app.js';
import { uid } from './model.js';
import { checkpoint } from './history.js';
import * as storage from './storage.js';
import { h, modal, popMenu, toast, confirmDialog, promptDialog, selectControl } from './ui.js';
import { icon } from './icons.js';
import { setProject, saveNow, blankProject } from './project.js';
import { buildDemoProject } from './samples.js';
import { openExportDialog, exportFramePNG } from './exporter.js';
import { openLibrary } from './library.js';
import { importImagePicker } from './imageio.js';
import { analyzeBuffer } from './lipsync.js';
import { decodeAsset } from './audio.js';
import { openWatch } from './present.js';

export function openMainMenu(anchor) {
  popMenu(anchor, [
    { header: app.project.name },
    { label: 'New project', icon: 'plus', onClick: newProject },
    { label: 'My projects…', icon: 'folder', onClick: openProjects },
    { label: 'Open the demo scene', icon: 'sparkle', onClick: openDemo },
    '-',
    { label: 'Watch full screen', icon: 'play', onClick: openWatch },
    { label: 'Export video…', icon: 'film', onClick: openExportDialog },
    { label: 'Export this frame (PNG)', icon: 'camera', onClick: exportFramePNG },
    '-',
    { label: 'Save project file (backup)', icon: 'download', onClick: saveProjectFile },
    { label: 'Open project file…', icon: 'upload', onClick: openProjectFile },
    '-',
    { label: 'Library…', icon: 'library', onClick: openLibrary },
    { label: 'Project settings…', icon: 'gear', onClick: openSettings },
    { label: 'Help & tips', icon: 'help', onClick: openHelp },
  ]);
}

export async function newProject() {
  await saveNow();
  setProject(blankProject());
  toast('New project. Draw a character or import a picture to begin.');
}

export async function openDemo() {
  await saveNow();
  setProject(buildDemoProject());
  toast('Demo loaded: press play, then try Animate mode.');
}

export async function renameProject() {
  const n = await promptDialog('Project name', app.project.name);
  if (n) {
    checkpoint();
    app.project.name = n;
    changed('name');
    emit('name');
  }
}

export async function openProjects() {
  await saveNow();
  let list = [];
  try { list = await storage.listProjects(); } catch (e) { list = []; }
  const grid = h('div', { class: 'grid-cards' });
  const m = modal({
    title: 'My projects',
    wide: true,
    body: h('div', null,
      h('p', null, 'Projects are saved automatically on this iPad. Use "Save project file" now and then to keep a backup in Files.'),
      grid),
    buttons: [{ label: 'New project', primary: true, onClick: () => newProject() }],
  });
  if (!list.length) grid.append(h('div', { class: 'empty' }, 'No saved projects yet.'));
  for (const it of list) {
    const del = h('button', {
      class: 'btn small danger',
      onclick: async (e) => {
        e.stopPropagation();
        if (it.id === app.project.id) { toast('That project is open right now.'); return; }
        if (!(await confirmDialog('Delete project?', `"${it.name}" will be deleted from this device.`, 'Delete', true))) return;
        await storage.deleteProject(it.id);
        card.remove();
      },
    }, 'Delete');
    const card = h('button', {
      class: 'card',
      onclick: async () => {
        if (it.id === app.project.id) { m.close(); return; }
        const p = await storage.loadProject(it.id);
        if (!p) { toast('Could not open that project.'); return; }
        m.close();
        setProject(p, { save: false });
      },
    },
    it.thumb ? h('img', { src: it.thumb, alt: '' }) : h('div', { class: 'card-img' }),
    h('div', { class: 'card-title' }, it.name, it.id === app.project.id ? ' (open)' : ''),
    h('div', { class: 'card-sub' }, h('span', null, new Date(it.updated).toLocaleDateString()), del));
    grid.append(card);
  }
}

export function saveProjectFile() {
  const p = app.project;
  const blob = new Blob([JSON.stringify(p)], { type: 'application/json' });
  storage.downloadBlob(blob, `${storage.safeName(p.name)}.puppet.json`);
  toast('Project file saved (check your Downloads in Files).');
}

export function openProjectFile() {
  const input = document.getElementById('file-project');
  input.value = '';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const p = JSON.parse(await storage.readFileAsText(file));
      if (!p || !Array.isArray(p.layers)) throw new Error('bad');
      p.id = uid('prj');
      await saveNow();
      setProject(p);
      toast(`Opened "${p.name}".`);
    } catch (e) {
      toast('That file is not a No Strings On Me project.');
    }
  };
  input.click();
}

const SIZES = [
  { value: '1280x720', label: 'HD 16:9 (1280×720)' },
  { value: '1920x1080', label: 'Full HD 16:9 (1920×1080)' },
  { value: '1080x1080', label: 'Square (1080×1080)' },
  { value: '1080x1920', label: 'Vertical 9:16 (1080×1920)' },
  { value: '1024x768', label: 'iPad 4:3 (1024×768)' },
];

export function openSettings() {
  const p = app.project;
  const size = `${p.width}x${p.height}`;
  const sizes = SIZES.some((s) => s.value === size) ? SIZES : [{ value: size, label: `Custom (${p.width}×${p.height})` }, ...SIZES];
  const st = { name: p.name, size, fps: String(p.fps), seconds: +(p.frames / p.fps).toFixed(2), bg: p.background };
  const nameIn = h('input', { type: 'text', class: 'text-input', value: st.name });
  const secIn = h('input', { type: 'number', class: 'num-input', value: st.seconds, min: 1, max: 600, step: 0.5, inputmode: 'decimal' });
  const bgIn = h('input', { type: 'color', class: 'color-input', value: st.bg });
  modal({
    title: 'Project settings',
    body: h('div', { class: 'form' },
      h('label', { class: 'field' }, 'Name', nameIn),
      h('label', { class: 'field' }, 'Stage size', selectControl(null, sizes, st.size, (v) => { st.size = v; })),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, 'Frames per second', selectControl(null, ['12', '15', '24', '25', '30'].map((v) => ({ value: v, label: `${v} fps${v === '12' ? ' (choppy cut-out look)' : ''}` })), st.fps, (v) => { st.fps = v; })),
        h('label', { class: 'field' }, 'Length (seconds)', secIn)),
      h('label', { class: 'field' }, 'Stage background colour', bgIn)),
    buttons: [
      { label: 'Cancel' },
      {
        label: 'Apply',
        primary: true,
        onClick: async () => {
          checkpoint();
          p.name = nameIn.value.trim() || p.name;
          const [w, hh] = st.size.split('x').map(Number);
          p.width = w;
          p.height = hh;
          p.background = bgIn.value;
          const fps = parseInt(st.fps, 10);
          if (fps !== p.fps) {
            const k = fps / p.fps;
            const sc = (o) => { o.keys.forEach((key) => { key.f = Math.round(key.f * k); }); const seen = new Set(); o.keys = o.keys.filter((key) => (seen.has(key.f) ? false : seen.add(key.f))); };
            for (const L of p.layers) { sc(L); L.parts.forEach(sc); }
            for (const c of p.audio) c.start = Math.round(c.start * k);
            p.fps = fps;
            for (const c of p.audio) {
              try {
                const buf = await decodeAsset(p, c.asset);
                if (buf) Object.assign(c, analyzeBuffer(buf, fps));
              } catch (e) { /* keep old */ }
            }
          }
          const secs = Math.max(1, parseFloat(secIn.value) || st.seconds);
          p.frames = Math.max(1, Math.round(secs * p.fps));
          app.frame = Math.min(app.frame, p.frames - 1);
          changed('settings');
          emit('project', { keepView: false });
          emit('name');
        },
      },
    ],
  });
}

export function openHelp() {
  modal({
    title: 'How to make a cartoon',
    wide: true,
    body: h('div', null,
      h('div', { class: 'welcome-steps' },
        h('div', null, h('b', null, h('span', { html: icon('brush', 18) }), '1. Draw'), 'Draw characters with the Brush and Shape fill tools, or import a photo / drawing (image button). Each thing goes on its own layer.'),
        h('div', null, h('b', null, h('span', { html: icon('bones', 18) }), '2. Rig'), 'Use Cut to lasso arms, legs, head, wheels. Drag the dots to where each part bends. Add a mouth with the Mouth tool.'),
        h('div', null, h('b', null, h('span', { html: icon('puppet', 18) }), '3. Animate'), 'Drag parts with your fingers or Pencil. Press Rec, grab parts during the countdown and act it out. Record voices with the mic.')),
      h('ul', { class: 'help-list' },
        h('li', null, h('b', null, 'Several limbs at once: '), 'use one finger per limb (and the Pencil) while recording. Or record one limb per pass: each pass only replaces the parts you touch.'),
        h('li', null, h('b', null, 'Slow motion: '), 'tap the 1× button next to Rec to record at half or quarter speed. It plays back at normal speed.'),
        h('li', null, h('b', null, 'Wheels: '), 'cut them with the Circle shape (or name a part "Wheel"). They roll by themselves when the car moves. "Always spin" is for fans and propellers.'),
        h('li', null, h('b', null, 'Talking: '), 'Rig mode → Mouth tool → tap the face. Then record a voice (mic) or import audio (♪). The mouth shapes are generated from the sound; pick who talks in the clip properties.'),
        h('li', null, h('b', null, 'Layers: '), 'lock (padlock) or hide (eye) layers so you can work on one without moving the others. "Dim other layers" fades the rest while you draw or rig.'),
        h('li', null, h('b', null, 'Pencil & fingers: '), 'once you use Apple Pencil, fingers pan and pinch-zoom the stage while the Pencil draws. In Animate mode fingers grab parts; touch empty space to pan.'),
        h('li', null, h('b', null, 'Reach (IK): '), 'drag a hand or foot and the arm or leg bends to follow it.'),
        h('li', null, h('b', null, 'Gaps at joints: '), 'after cutting a limb from a photo, paint over the hole on the body (Draw mode, select the body part) so nothing shows when the limb moves.'),
        h('li', null, h('b', null, 'Saving: '), 'everything autosaves on this device. Add the app to your Home Screen (Share → Add to Home Screen) for full screen, and save a project file now and then as a backup.'),
        h('li', null, h('b', null, 'Keyboard: '), h('span', { class: 'kbd' }, 'Space'), ' play · ', h('span', { class: 'kbd' }, '⌘Z'), ' undo · ', h('span', { class: 'kbd' }, '1 2 3'), ' modes · ', h('span', { class: 'kbd' }, '← →'), ' frames · ', h('span', { class: 'kbd' }, 'R'), ' record'))),
    buttons: [{ label: 'Got it', primary: true }],
  });
}

export function showWelcome() {
  modal({
    title: 'No Strings On Me',
    wide: true,
    body: h('div', null,
      h('p', null, 'Make cut-out cartoons with puppet controls. Draw or import characters, cut them into moving parts, then perform them with your fingers and Apple Pencil. Mouths lip-sync to your voice automatically.'),
      h('div', { class: 'welcome-steps' },
        h('div', null, h('b', null, h('span', { html: icon('brush', 18) }), 'Draw'), 'Brush, cut-paper shapes, or a photo of a drawing.'),
        h('div', null, h('b', null, h('span', { html: icon('bones', 18) }), 'Rig'), 'Lasso limbs and wheels, set the joints, add a mouth.'),
        h('div', null, h('b', null, h('span', { html: icon('puppet', 18) }), 'Animate'), 'Grab parts and perform. Record voices for lip-sync.'))),
    buttons: [
      { label: 'Start blank', onClick: () => {} },
      { label: 'Import a picture', onClick: () => importImagePicker() },
      { label: 'Open the demo', primary: true, onClick: () => openDemo() },
    ],
  });
}
