// Loading / saving whole projects.
import { app, emit, fixSelection } from './app.js';
import { normalizeProject, createProject, createLayer, createPart } from './model.js';
import { clearHistory } from './history.js';
import * as audio from './audio.js';
import * as storage from './storage.js';
import { renderFrameTo } from './render.js';
import { stop } from './player.js';

export function blankProject() {
  const p = createProject();
  const layer = createLayer(p, 'Layer 1');
  layer.parts.push(createPart('Body'));
  p.layers.push(layer);
  return p;
}

export function setProject(p, { save = true } = {}) {
  stop();
  normalizeProject(p);
  app.project = p;
  app.frame = 0;
  app.frameF = 0;
  app.selectedClipId = null;
  app.overrides.clear();
  app.selKeys.clear();
  app.activeLayerId = null;
  app.activePartId = null;
  app.contentPreview = null;
  fixSelection();
  clearHistory();
  emit('project');
  emit('selection');
  audio.decodeAllAudio(p).then(() => emit('audio'));
  if (save) saveNow();
}

let lastThumb = 0, thumb = null, saving = false, again = false;
function makeThumb() {
  const p = app.project;
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = Math.round((320 * p.height) / p.width);
  try {
    renderFrameTo(c, p, Math.min(app.frame, p.frames - 1));
    return c.toDataURL('image/jpeg', 0.7);
  } catch (e) {
    return null;
  } finally {
    c.width = c.height = 0;
  }
}

export async function saveNow() {
  const p = app.project;
  if (!p) return;
  if (saving) { again = true; return; }
  saving = true;
  try {
    if (!thumb || Date.now() - lastThumb > 8000) {
      thumb = makeThumb();
      lastThumb = Date.now();
    }
    await storage.saveProject(p, thumb);
    emit('saved');
  } catch (e) {
    console.warn('autosave failed', e);
    emit('save-failed', e);
  } finally {
    saving = false;
    if (again) { again = false; saveNow(); }
  }
}
