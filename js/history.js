// Undo / redo by JSON snapshots of the project (assets are append-only and kept out of snapshots).
import { app, emit, fixSelection } from './app.js';

const undoStack = [];
const redoStack = [];
const LIMIT = 50;

function snapshot() {
  const { assets, ...rest } = app.project;
  return JSON.stringify(rest);
}

export function checkpoint() {
  if (!app.project) return;
  undoStack.push(snapshot());
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  emit('history');
}

// Drop the most recent checkpoint (when an action turned out to change nothing).
export function discardCheckpoint() {
  undoStack.pop();
  emit('history');
}

function restore(s) {
  const assets = app.project.assets;
  const p = JSON.parse(s);
  p.assets = assets;
  app.project = p;
  app.overrides.clear();
  app.selKeys.clear();
  fixSelection();
  emit('project', { keepView: true });
  emit('changed', 'doc');
  emit('autosave');
}

export function undo() {
  if (!undoStack.length || app.recording) return false;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  emit('history');
  return true;
}

export function redo() {
  if (!redoStack.length || app.recording) return false;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  emit('history');
  return true;
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  emit('history');
}
