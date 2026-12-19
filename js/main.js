// Boot: wires the UI together, restores the last project and handles global shortcuts.
import { app, on, emit, activeLayer } from './app.js';
import { icon } from './icons.js';
import { initEditor, fitView, requestRender, isTyping, zoomBy, ed } from './editor.js';
import { initToolbar, setMode, setTool } from './toolbar.js';
import { initPanels, deletePart } from './panels.js';
import { initTimeline, deleteSelectedKeys } from './timeline.js';
import { undo, redo, canUndo, canRedo } from './history.js';
import { onImageLoaded } from './render.js';
import { togglePlay, play, stop, setFrame } from './player.js';
import { setProject, saveNow, blankProject } from './project.js';
import { openMainMenu, renameProject, showWelcome } from './menu.js';
import { importImageFile } from './imageio.js';
import { TOOLS } from './tools/index.js';
import { closeNameChips } from './tools/rig.js';
import * as storage from './storage.js';
import { toast } from './ui.js';
import { openWatch } from './present.js';
import { curve } from './tools/curve.js';

const $ = (id) => document.getElementById(id);

const HINTS = {
  draw: 'Draw with the Pencil or a finger · two fingers pan & zoom',
  rig: 'Cut out limbs, then drag the dots to the joints',
  animate: 'Drag parts to pose · press Rec and perform · several fingers = several limbs',
};
let hintTimer = null;
function showHint(text) {
  const el = $('hint');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

function initTopbar() {
  $('btn-menu').innerHTML = icon('menu');
  $('btn-undo').innerHTML = icon('undo');
  $('btn-redo').innerHTML = icon('redo');
  $('btn-fit').innerHTML = icon('fit');
  $('btn-timeline').innerHTML = icon('timeline');
  $('btn-panel').innerHTML = icon('panel');
  document.querySelectorAll('.mode-ic').forEach((el) => { el.innerHTML = icon(el.dataset.icon, 18); });
  $('btn-menu').onclick = (e) => openMainMenu(e.currentTarget);
  $('btn-undo').onclick = () => undo();
  $('btn-redo').onclick = () => redo();
  $('btn-fit').onclick = () => fitView();
  $('btn-watch').innerHTML = `${icon('play', 20)}<span>Watch</span>`;
  $('btn-watch').onclick = () => openWatch();
  $('btn-timeline').onclick = () => { document.body.classList.toggle('tl-collapsed'); };
  $('btn-panel').onclick = () => {
    const overlay = matchMedia('(max-width: 900px), (orientation: portrait)').matches;
    document.body.classList.toggle(overlay ? 'side-open' : 'side-collapsed');
  };
  $('project-name').onclick = renameProject;
  document.querySelectorAll('#mode-seg button').forEach((b) => {
    b.onclick = () => setMode(b.dataset.mode);
  });
  const syncMode = () => {
    document.querySelectorAll('#mode-seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === app.mode));
    document.body.dataset.mode = app.mode;
  };
  const syncHistory = () => {
    $('btn-undo').disabled = !canUndo();
    $('btn-redo').disabled = !canRedo();
  };
  const syncName = () => { $('project-name').textContent = app.project ? app.project.name : ''; };
  syncMode();
  on('mode', () => { syncMode(); showHint(HINTS[app.mode]); closeNameChips(); });
  on('tool', () => {
    if (app.mode === 'draw' && app.tools.draw === 'curve') showHint('Tap for sharp points, press and drag for curves · tap the first point to close');
  });
  on('history', syncHistory);
  on('project', () => { syncName(); syncHistory(); });
  on('name', syncName);
  syncHistory();
}

function initShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (isTyping(e) || !app.project) return;
    const k = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod) return;
    if (k === ' ') { e.preventDefault(); togglePlay(); return; }
    if (k === 'arrowleft') { setFrame(app.frame - (e.shiftKey ? 10 : 1)); return; }
    if (k === 'arrowright') { setFrame(app.frame + (e.shiftKey ? 10 : 1)); return; }
    if (k === 'home') { setFrame(0); return; }
    if (k === '1') return setMode('draw');
    if (k === '2') return setMode('rig');
    if (k === '3') return setMode('animate');
    if (k === 'r' && app.mode === 'animate') { if (app.recording || app.countdown) stop(); else play({ record: true }); return; }
    if (k === '+' || k === '=') return zoomBy(1.25);
    if (k === '-') return zoomBy(0.8);
    if (k === '0') return fitView();
    if (curve.s && app.mode === 'draw') {
      if (k === 'delete' || k === 'backspace') { e.preventDefault(); curve.deletePoint(); return; }
      if (k === 'enter' || k === 'escape') { e.preventDefault(); curve.finish(); return; }
    }
    if (k === 'delete' || k === 'backspace') {
      if (app.selKeys.size || app.mode === 'animate') deleteSelectedKeys();
      else if (app.mode === 'rig' && app.activePartId) {
        const L = activeLayer();
        const part = L && L.parts.find((q) => q.id === app.activePartId);
        if (part) deletePart(part);
      }
      return;
    }
    const tool = TOOLS[app.mode].find((t) => t.key === k);
    if (tool) setTool(tool.id);
  });
}

function initDropAndPaste() {
  const isImg = (f) => f && f.type && f.type.startsWith('image/');
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = [...(e.dataTransfer ? e.dataTransfer.files : [])].find(isImg);
    if (f) importImageFile(f).catch((err) => toast(err.message));
  });
  window.addEventListener('paste', (e) => {
    if (isTyping(e)) return;
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith('image/'));
    const f = item && item.getAsFile();
    if (f) { e.preventDefault(); importImageFile(f).catch((err) => toast(err.message)); }
  });
}

async function boot() {
  // keep iOS from zooming / scrolling the page itself
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

  app.project = blankProject();
  initTopbar();
  initEditor($('stage'));
  initToolbar();
  initPanels();
  initTimeline();
  initShortcuts();
  initDropAndPaste();
  onImageLoaded(() => requestRender());

  on('autosave', () => { if (!app.playing) saveNow(); });
  on('play', () => { if (!app.playing) saveNow(); });
  on('save-failed', () => toast('Could not autosave (storage full?). Save a project file from the menu.', 5000));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
  window.addEventListener('pagehide', () => saveNow());

  // restore the last project, or welcome a new user
  let loaded = null;
  const last = storage.lastProjectId();
  if (last) {
    try { loaded = await storage.loadProject(last); } catch (e) { loaded = null; }
  }
  if (loaded) setProject(loaded, { save: false });
  else {
    setProject(blankProject(), { save: false });
    showWelcome();
  }
  storage.requestPersistence();
  showHint(HINTS[app.mode]);
  emit('mode');

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.__nsom = { app, ed }; // handy for debugging
  window.__nsomView = () => ed.view;
}

boot();
