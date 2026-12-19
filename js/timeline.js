// Timeline: transport controls + a canvas with the ruler, audio clips and keyframes per layer/part.
import { app, emit, on, activeLayer, selectLayer, selectPart, changed, currentFrame } from './app.js';
import { icon } from './icons.js';
import { h, iconBtn, toast, popMenu } from './ui.js';
import { togglePlay, play, stop, setFrame } from './player.js';
import { checkpoint, discardCheckpoint } from './history.js';
import { setKey, removeKey, moveKeys, keyAt } from './anim.js';
import { getPose } from './scene.js';
import { deepClone, findLayer, findPart } from './model.js';
import { getPeaks } from './audio.js';
import { toggleVoiceRecording, importAudioPicker, isRecordingVoice } from './voice.js';
import { VISEME_INFO } from './mouth.js';
import { clamp } from './geom.js';

const HEADER_W = 156;
const RULER_H = 26;
const ROW_H = 30;
const AUDIO_H = 44;

const tl = {
  canvas: null, ctx: null, dpr: 1, w: 1, h: 1,
  scrollX: 0, scrollY: 0, ppf: 10,
  expanded: new Set(),
  collapsed: new Set(),
  rows: [],
  pointers: new Map(),
  drag: null,
};

const fx = (f) => HEADER_W + (f - tl.scrollX) * tl.ppf;
const xf = (x) => (x - HEADER_W) / tl.ppf + tl.scrollX;

// rows of a part's face tracks (where the eyes look, the eyebrows)
const subRow = (r) => r.type === 'gaze' || r.type === 'brows';

function buildRows() {
  const p = app.project;
  const rows = [{ type: 'audio', h: AUDIO_H }];
  for (const layer of [...p.layers].reverse()) {
    const open = (tl.expanded.has(layer.id) || layer.id === app.activeLayerId) && !tl.collapsed.has(layer.id);
    rows.push({ type: 'layer', layer, h: ROW_H, open });
    if (open) {
      const face = (part) => {
        if (part.eyes && part.eyes.keys.length) rows.push({ type: 'gaze', layer, part, h: ROW_H - 4 });
        if (part.brows && part.brows.keys.length) rows.push({ type: 'brows', layer, part, h: ROW_H - 4 });
      };
      for (const part of [...layer.parts].reverse()) {
        if (layer.parts.length > 1) rows.push({ type: 'part', layer, part, h: ROW_H - 2 });
        face(part);
      }
    }
  }
  let y = 0;
  for (const r of rows) { r.y = y; y += r.h; }
  tl.rows = rows;
  tl.contentH = y;
}

function rowAt(y) {
  const yy = y - RULER_H + tl.scrollY;
  return tl.rows.find((r) => yy >= r.y && yy < r.y + r.h) || null;
}

const rowY = (r) => RULER_H + r.y - tl.scrollY;

function niceStep() {
  const fps = app.project.fps;
  const cands = [1, 2, 5, 10, fps / 2, fps, fps * 2, fps * 5, fps * 10, fps * 30, fps * 60];
  for (const c of cands) if (c * tl.ppf >= 56) return c;
  return cands[cands.length - 1];
}

function fmtTime(f) {
  const s = f / app.project.fps;
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

// ---------------- drawing ----------------
function draw() {
  const { ctx, dpr } = tl;
  if (!ctx || !app.project) return;
  const p = app.project;
  buildRows();
  const W = tl.w, H = tl.h;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1b1d24';
  ctx.fillRect(0, 0, W, H);

  // rows
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER_H, W, H - RULER_H);
  ctx.clip();
  for (const r of tl.rows) {
    const y = rowY(r);
    if (y > H || y + r.h < RULER_H) continue;
    const active = (r.type === 'layer' && r.layer.id === app.activeLayerId && (!app.activePartId || r.layer.parts.length <= 1)) ||
      ((r.type === 'part' || subRow(r)) && r.part.id === app.activePartId);
    ctx.fillStyle = active ? 'rgba(255,138,61,0.10)' : r.type === 'layer' ? '#22242d' : '#1f2129';
    ctx.fillRect(0, y, W, r.h);
    ctx.fillStyle = '#2c3040';
    ctx.fillRect(0, y + r.h - 1, W, 1);
    if (r.type === 'audio') drawAudioRow(y, r.h);
    else drawKeysRow(r, y);
  }
  // beyond end
  const endX = fx(p.frames);
  if (endX < W) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(Math.max(HEADER_W, endX), RULER_H, W - endX, H);
  }
  ctx.restore();

  // ruler
  ctx.fillStyle = '#262934';
  ctx.fillRect(HEADER_W, 0, W - HEADER_W, RULER_H);
  const step = niceStep();
  const f0 = Math.max(0, Math.floor(tl.scrollX / step) * step);
  ctx.font = '11px -apple-system, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (let f = f0; fx(f) < W; f += step) {
    const x = fx(f);
    if (x < HEADER_W - 1) continue;
    ctx.fillStyle = '#5a6078';
    ctx.fillRect(Math.round(x), 14, 1, RULER_H - 14);
    ctx.fillStyle = '#aab0c6';
    const label = f % p.fps === 0 ? `${f / p.fps}s` : `${f + 1}`;
    ctx.fillText(label, x + 3, 9);
    const minor = step / 5;
    if (minor * tl.ppf >= 8 && Number.isInteger(minor)) {
      ctx.fillStyle = '#41465a';
      for (let k = 1; k < 5; k++) ctx.fillRect(Math.round(fx(f + minor * k)), 20, 1, RULER_H - 20);
    }
  }

  // playhead
  const ph = fx(currentFrame());
  if (ph >= HEADER_W - 2 && ph <= W) {
    ctx.fillStyle = app.recording ? '#ff3b4f' : '#ff8a3d';
    ctx.fillRect(Math.round(ph) - 1, RULER_H, 2, H);
    ctx.beginPath();
    ctx.moveTo(ph - 7, 0); ctx.lineTo(ph + 7, 0); ctx.lineTo(ph + 7, 12); ctx.lineTo(ph, 20); ctx.lineTo(ph - 7, 12);
    ctx.closePath();
    ctx.fill();
  }

  // header column
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER_H, HEADER_W, H - RULER_H);
  ctx.clip();
  for (const r of tl.rows) {
    const y = rowY(r);
    if (y > H || y + r.h < RULER_H) continue;
    const active = (r.type === 'layer' && r.layer.id === app.activeLayerId) || ((r.type === 'part' || subRow(r)) && r.part.id === app.activePartId);
    ctx.fillStyle = active ? '#3a2b22' : r.type === 'layer' || r.type === 'audio' ? '#262934' : '#1f2129';
    ctx.fillRect(0, y, HEADER_W, r.h);
    ctx.fillStyle = '#2c3040';
    ctx.fillRect(0, y + r.h - 1, HEADER_W, 1);
    ctx.fillStyle = active ? '#ffb27e' : '#dfe2ec';
    ctx.font = `${r.type === 'part' || subRow(r) ? 12 : 13}px -apple-system, system-ui, sans-serif`;
    let label = '', x = 10;
    if (r.type === 'audio') { label = '🎙 Voices & sound'; }
    else if (r.type === 'layer') {
      if (r.layer.parts.length > 1) {
        ctx.fillStyle = '#8a90a8';
        ctx.fillText(r.open ? '▾' : '▸', 8, y + r.h / 2);
        ctx.fillStyle = active ? '#ffb27e' : '#dfe2ec';
      }
      x = 24;
      label = r.layer.name;
      if (!r.layer.visible) ctx.globalAlpha = 0.45;
    } else if (r.type === 'gaze') { x = r.layer.parts.length > 1 ? 46 : 34; label = `◎ ${r.part.name} look`; ctx.fillStyle = '#ffb27e'; }
    else if (r.type === 'brows') { x = r.layer.parts.length > 1 ? 46 : 34; label = `⌒ ${r.part.name} brows`; ctx.fillStyle = '#c9b0ff'; }
    else { x = 34; label = r.part.name; }
    ctx.fillText(ellipsize(ctx, label, HEADER_W - x - 6), x, y + r.h / 2);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  ctx.fillStyle = '#262934';
  ctx.fillRect(0, 0, HEADER_W, RULER_H);
  ctx.fillStyle = '#aab0c6';
  ctx.font = '600 11px -apple-system, system-ui, sans-serif';
  ctx.fillText(`${p.fps} fps · ${fmtTime(p.frames)}`, 10, RULER_H / 2);
  ctx.fillStyle = '#353a4c';
  ctx.fillRect(HEADER_W - 1, 0, 1, H);
}

function ellipsize(ctx, s, max) {
  if (ctx.measureText(s).width <= max) return s;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

function diamond(ctx, x, y, r, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
}

function drawKeysRow(r, y) {
  const { ctx } = tl;
  const cy = y + r.h / 2;
  const obj = objForRow(r);
  const tint = r.type === 'layer' ? '#4cc3ff' : r.type === 'gaze' ? '#ffb27e' : r.type === 'brows' ? '#c9b0ff' : '#e8eaf2';
  // summary of part keys on a collapsed layer row
  if (r.type === 'layer' && (!r.open || r.layer.parts.length <= 1)) {
    const seen = new Set();
    for (const part of r.layer.parts) {
      for (const k of part.keys) seen.add(k.f);
      if (part.eyes) for (const k of part.eyes.keys) seen.add(k.f);
      if (part.brows) for (const k of part.brows.keys) seen.add(k.f);
    }
    ctx.fillStyle = '#6d7390';
    for (const f of seen) {
      const x = fx(f);
      if (x < HEADER_W - 5 || x > tl.w + 5) continue;
      ctx.fillRect(x - 1.5, cy - 1.5, 3, 3);
    }
  }
  // spans between keys
  const keys = obj.keys;
  if (keys.length > 1) {
    ctx.fillStyle = r.type === 'layer' ? 'rgba(76,195,255,0.18)' : r.type === 'gaze' ? 'rgba(255,178,126,0.12)'
      : r.type === 'brows' ? 'rgba(177,140,255,0.14)' : 'rgba(255,255,255,0.08)';
    ctx.fillRect(fx(keys[0].f), cy - 3, (keys[keys.length - 1].f - keys[0].f) * tl.ppf, 6);
  }
  const dense = tl.ppf < 3;
  for (const k of keys) {
    const x = fx(k.f);
    if (x < HEADER_W - 8 || x > tl.w + 8) continue;
    const sel = app.selKeys.has(`${obj.id}|${k.f}`);
    if (dense && !sel) {
      ctx.fillStyle = tint;
      ctx.fillRect(x - 1, cy - 4, 2, 8);
    } else if (r.type === 'gaze') {
      ctx.beginPath();
      ctx.arc(x, cy, sel ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fillStyle = sel ? '#ff8a3d' : k.w > 0 ? tint : '#1f2129';
      ctx.fill();
      ctx.strokeStyle = sel ? '#111' : tint;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (r.type === 'brows') {
      // rounded square; hollow = neutral brows
      const s = sel ? 6 : 4.5;
      ctx.beginPath();
      ctx.moveTo(x - s + 2, cy - s); ctx.arcTo(x + s, cy - s, x + s, cy + s, 2); ctx.arcTo(x + s, cy + s, x - s, cy + s, 2);
      ctx.arcTo(x - s, cy + s, x - s, cy - s, 2); ctx.arcTo(x - s, cy - s, x + s, cy - s, 2); ctx.closePath();
      ctx.fillStyle = sel ? '#ff8a3d' : (k.lift || k.furrow) ? tint : '#1f2129';
      ctx.fill();
      ctx.strokeStyle = sel ? '#111' : tint;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else diamond(ctx, x, cy, sel ? 7 : 5.5, sel ? '#ff8a3d' : tint, '#111');
  }
}

const VIS_COLORS = { X: null, M: '#7a5cff', A: '#ff8a3d', E: '#ffd23b', O: '#4cc3ff', U: '#3fd0a6', F: '#ff6fb0', L: '#b0e05a' };

function drawAudioRow(y, rh) {
  const { ctx } = tl;
  const p = app.project;
  if (!p.audio.length) {
    ctx.fillStyle = '#6d7390';
    ctx.font = '12px -apple-system, system-ui, sans-serif';
    ctx.fillText('Tap the mic to record a voice, or ♪ to import audio. Mouths lip-sync automatically.', HEADER_W + 10, y + rh / 2);
    return;
  }
  for (const clip of p.audio) {
    const len = clip.vis ? clip.vis.length : Math.round((clip.duration || 1) * p.fps);
    const x0 = fx(clip.start), x1 = fx(clip.start + len);
    if (x1 < HEADER_W || x0 > tl.w) continue;
    const sel = clip.id === app.selectedClipId;
    const top = y + 4, hh = rh - 8;
    ctx.save();
    ctx.beginPath();
    ctx.rect(Math.max(HEADER_W, x0), top, x1 - Math.max(HEADER_W, x0), hh);
    ctx.clip();
    ctx.fillStyle = sel ? '#4a3527' : '#2f3a4f';
    ctx.fillRect(x0, top, x1 - x0, hh);
    // viseme strip
    if (clip.vis) {
      for (let i = 0; i < clip.vis.length; i++) {
        const c = VIS_COLORS[clip.vis[i]];
        if (!c) continue;
        ctx.fillStyle = c;
        ctx.fillRect(fx(clip.start + i), top + hh - 4, Math.max(1, tl.ppf), 4);
      }
    }
    // waveform
    const peaks = getPeaks(clip.asset);
    if (peaks) {
      ctx.fillStyle = sel ? '#ffb27e' : '#8fb7ff';
      const mid = top + (hh - 4) / 2;
      const pxPerSec = p.fps * tl.ppf;
      const start = Math.max(x0, HEADER_W), end = Math.min(x1, tl.w);
      for (let x = start; x < end; x += 2) {
        const t = (x - x0) / pxPerSec;
        const v = peaks[Math.min(peaks.length - 1, Math.floor(t * 100))] || 0;
        const a = Math.max(1, v * (hh - 8) * 0.9);
        ctx.fillRect(x, mid - a / 2, 1.5, a);
      }
    }
    ctx.fillStyle = '#fff';
    ctx.font = '600 11px -apple-system, system-ui, sans-serif';
    const spk = clip.speaker && findLayer(p, clip.speaker);
    ctx.fillText(`${clip.name}${spk ? ` → ${spk.name}` : ' (no speaker)'}`, Math.max(x0, HEADER_W) + 6, top + 9);
    ctx.restore();
    ctx.strokeStyle = sel ? '#ff8a3d' : '#4c5a78';
    ctx.lineWidth = sel ? 2 : 1;
    ctx.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, hh - 1);
  }
}

let queued = false;
export function redrawTimeline() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; draw(); });
}

// ---------------- interaction ----------------
function objForRow(r) {
  return r.type === 'layer' ? r.layer : r.type === 'part' ? r.part : r.type === 'gaze' ? r.part.eyes : r.type === 'brows' ? r.part.brows : null;
}

function hitKey(r, x) {
  const obj = objForRow(r);
  if (!obj) return null;
  let best = null, bd = 14;
  for (const k of obj.keys) {
    const d = Math.abs(fx(k.f) - x);
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

function hitClip(x) {
  const p = app.project;
  const f = xf(x);
  for (let i = p.audio.length - 1; i >= 0; i--) {
    const c = p.audio[i];
    const len = c.vis ? c.vis.length : (c.duration || 1) * p.fps;
    if (f >= c.start && f <= c.start + len) return c;
  }
  return null;
}

function local(e) {
  const r = tl.canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function scrubTo(x) {
  setFrame(clamp(Math.round(xf(x)), 0, app.project.frames - 1));
}

function onDown(e) {
  e.preventDefault();
  tl.canvas.setPointerCapture(e.pointerId);
  const [x, y] = local(e);
  tl.pointers.set(e.pointerId, { x, y });
  if (tl.pointers.size === 2) {
    // two fingers: scroll / zoom the timeline
    if (tl.drag && tl.drag.type === 'keys' && tl.drag.moved) finishKeyDrag();
    const pts = [...tl.pointers.values()];
    tl.drag = { type: 'pan', cx: (pts[0].x + pts[1].x) / 2, cy: (pts[0].y + pts[1].y) / 2, d: Math.abs(pts[0].x - pts[1].x), sx: tl.scrollX, sy: tl.scrollY, ppf: tl.ppf };
    return;
  }
  if (tl.pointers.size > 2) return;
  if (e.pointerType === 'mouse' && e.button === 1) {
    tl.drag = { type: 'pan', cx: x, cy: y, d: 0, sx: tl.scrollX, sy: tl.scrollY, ppf: tl.ppf };
    return;
  }
  if (y < RULER_H) {
    if (x < HEADER_W) return;
    tl.drag = { type: 'scrub' };
    scrubTo(x);
    return;
  }
  const r = rowAt(y);
  if (x < HEADER_W) {
    if (!r) return;
    if (r.type === 'layer') {
      if (x < 24 && r.layer.parts.length > 1) {
        if (r.open) { tl.collapsed.add(r.layer.id); tl.expanded.delete(r.layer.id); }
        else { tl.expanded.add(r.layer.id); tl.collapsed.delete(r.layer.id); }
        redrawTimeline();
        return;
      }
      selectLayer(r.layer.id);
    } else if (r.type === 'part' || subRow(r)) selectPart(r.layer.id, r.part.id);
    return;
  }
  if (r && r.type === 'audio') {
    const c = hitClip(x);
    if (c) {
      app.selectedClipId = c.id;
      emit('audio');
      tl.drag = { type: 'clip', clip: c, x0: x, start: c.start, moved: false };
      redrawTimeline();
      return;
    }
    if (app.selectedClipId) { app.selectedClipId = null; emit('audio'); }
  }
  if (r && (r.type === 'layer' || r.type === 'part' || subRow(r))) {
    const k = hitKey(r, x);
    const obj = objForRow(r);
    if (k) {
      const id = `${obj.id}|${k.f}`;
      if (!app.selKeys.has(id)) {
        app.selKeys.clear();
        app.selKeys.add(id);
      }
      if (r.type === 'part' || subRow(r)) selectPart(r.layer.id, r.part.id);
      else selectLayer(r.layer.id);
      // snapshot every selected key's object for live dragging
      const groups = new Map();
      for (const s of app.selKeys) {
        const [oid, f] = s.split('|');
        const o = findObj(oid);
        if (!o) continue;
        if (!groups.has(o)) groups.set(o, { orig: deepClone(o.keys), frames: [] });
        groups.get(o).frames.push(+f);
      }
      tl.drag = { type: 'keys', x0: x, groups, delta: 0, moved: false, tapFrame: k.f };
      redrawTimeline();
      return;
    }
    if (app.selKeys.size) { app.selKeys.clear(); }
  }
  tl.drag = { type: 'scrub' };
  scrubTo(x);
}

function findObj(id) {
  const p = app.project;
  for (const l of p.layers) {
    if (l.id === id) return l;
    const part = findPart(l, id);
    if (part) return part;
    const eyed = l.parts.find((q) => q.eyes && q.eyes.id === id);
    if (eyed) return eyed.eyes;
    const browed = l.parts.find((q) => q.brows && q.brows.id === id);
    if (browed) return browed.brows;
  }
  return null;
}

function onMove(e) {
  if (!tl.pointers.has(e.pointerId)) return;
  const [x, y] = local(e);
  tl.pointers.set(e.pointerId, { x, y });
  const d = tl.drag;
  if (!d) return;
  if (d.type === 'pan') {
    const pts = [...tl.pointers.values()];
    const cx = pts.length > 1 ? (pts[0].x + pts[1].x) / 2 : pts[0].x;
    const cy = pts.length > 1 ? (pts[0].y + pts[1].y) / 2 : pts[0].y;
    if (pts.length > 1 && d.d > 20) {
      const nd = Math.abs(pts[0].x - pts[1].x);
      const anchor = (d.cx - HEADER_W) / d.ppf + d.sx;
      tl.ppf = clamp(d.ppf * (nd / d.d), 1.5, 48);
      tl.scrollX = Math.max(0, anchor - (cx - HEADER_W) / tl.ppf);
    } else tl.scrollX = Math.max(0, d.sx - (cx - d.cx) / tl.ppf);
    tl.scrollY = clamp(d.sy - (cy - d.cy), 0, Math.max(0, tl.contentH - (tl.h - RULER_H)));
    redrawTimeline();
  } else if (d.type === 'scrub') {
    scrubTo(x);
    autoScroll(x);
  } else if (d.type === 'clip') {
    const delta = Math.round((x - d.x0) / tl.ppf);
    if (delta && !d.moved) { checkpoint(); d.moved = true; }
    if (d.moved) {
      d.clip.start = Math.max(0, d.start + delta);
      redrawTimeline();
    }
  } else if (d.type === 'keys') {
    const delta = Math.round((x - d.x0) / tl.ppf);
    if (delta !== d.delta) {
      if (!d.moved) { checkpoint(); d.moved = true; }
      d.delta = delta;
      for (const [o, g] of d.groups) {
        o.keys = deepClone(g.orig);
        const minF = Math.min(...g.frames);
        moveKeys(o, g.frames, Math.max(delta, -minF));
      }
      app.selKeys.clear();
      for (const [o, g] of d.groups) {
        const minF = Math.min(...g.frames);
        for (const f of g.frames) app.selKeys.add(`${o.id}|${f + Math.max(delta, -minF)}`);
      }
      emit('changed', 'keys');
      redrawTimeline();
    }
  }
}

function finishKeyDrag() {
  changed('keys');
  emit('keys');
}

function onUp(e) {
  if (!tl.pointers.has(e.pointerId)) return;
  tl.pointers.delete(e.pointerId);
  const d = tl.drag;
  if (tl.pointers.size > 0) {
    if (d && d.type === 'pan') {
      const pts = [...tl.pointers.values()];
      tl.drag = { type: 'pan', cx: pts[0].x, cy: pts[0].y, d: 0, sx: tl.scrollX, sy: tl.scrollY, ppf: tl.ppf };
    }
    return;
  }
  tl.drag = null;
  if (!d) return;
  if (d.type === 'clip' && d.moved) { changed('audio'); emit('audio'); }
  if (d.type === 'keys') {
    if (d.moved) finishKeyDrag();
    else setFrame(d.tapFrame);
  }
}

function onWheel(e) {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const [x] = local(e);
    const anchor = xf(x);
    tl.ppf = clamp(tl.ppf * Math.exp(-e.deltaY * 0.01), 1.5, 48);
    tl.scrollX = Math.max(0, anchor - (x - HEADER_W) / tl.ppf);
  } else {
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    tl.scrollX = Math.max(0, tl.scrollX + dx / tl.ppf);
    tl.scrollY = clamp(tl.scrollY + dy, 0, Math.max(0, tl.contentH - (tl.h - RULER_H)));
  }
  redrawTimeline();
}

function autoScroll(x) {
  const visible = (tl.w - HEADER_W) / tl.ppf;
  if (x > tl.w - 20) tl.scrollX = Math.min(app.project.frames - visible * 0.5, tl.scrollX + 2);
  if (x < HEADER_W + 10) tl.scrollX = Math.max(0, tl.scrollX - 2);
}

function followPlayhead() {
  const f = currentFrame();
  const visible = (tl.w - HEADER_W) / tl.ppf;
  if (f < tl.scrollX || f > tl.scrollX + visible - 2) {
    tl.scrollX = Math.max(0, f - (app.playing ? 2 : visible * 0.3));
  }
}

export function zoomTimeline(f) {
  const center = tl.scrollX + (tl.w - HEADER_W) / tl.ppf / 2;
  tl.ppf = clamp(tl.ppf * f, 1.5, 48);
  tl.scrollX = Math.max(0, center - (tl.w - HEADER_W) / tl.ppf / 2);
  redrawTimeline();
}

export function fitTimeline() {
  tl.ppf = clamp((tl.w - HEADER_W - 20) / Math.max(1, app.project.frames), 1.5, 48);
  tl.scrollX = 0;
  redrawTimeline();
}

// ---------------- key commands ----------------
export function keyCurrent() {
  const layer = activeLayer();
  if (!layer) return;
  const part = layer.parts.find((q) => q.id === app.activePartId);
  checkpoint();
  const f = currentFrame();
  const targets = part && part.parentId ? [part] : [layer, ...layer.parts.filter((q) => q.keys.length)];
  for (const obj of targets) setKey(obj, app.frame, getPose(obj, f, { overrides: app.overrides }));
  changed('keys');
  emit('keys');
  toast(`Key set at frame ${app.frame + 1}`);
}

export function deleteSelectedKeys() {
  if (!app.selKeys.size) {
    // fall back to the key under the playhead for the selected part / layer
    const layer = activeLayer();
    const part = layer && layer.parts.find((q) => q.id === app.activePartId);
    const obj = part && keyAt(part, app.frame) ? part : layer && keyAt(layer, app.frame) ? layer : null;
    if (!obj) { toast('Select a key (diamond) in the timeline first.'); return; }
    checkpoint();
    removeKey(obj, app.frame);
  } else {
    checkpoint();
    for (const s of app.selKeys) {
      const [oid, f] = s.split('|');
      const o = findObj(oid);
      if (o) removeKey(o, +f);
    }
    app.selKeys.clear();
  }
  changed('keys');
  emit('keys');
}

// ---------------- transport ----------------
function buildTransport() {
  const el = document.getElementById('transport');
  el.innerHTML = '';
  const playBtn = iconBtn(app.playing ? 'pause' : 'play', 'Play / pause (Space)', () => togglePlay(), 'play-btn');
  const recBtn = h('button', {
    class: `icon-btn rec-btn ${app.recording || app.countdown ? 'on' : ''}`,
    title: 'Record puppet motion: press, grab parts during the countdown, then move them',
    'aria-label': 'Record motion',
    html: `${icon(app.recording || app.countdown ? 'stop' : 'record')}<span style="margin-left:4px;font-weight:600">Rec</span>`,
    onclick: () => {
      if (app.recording || app.countdown) stop();
      else {
        if (app.mode !== 'animate') { app.mode = 'animate'; emit('mode'); }
        if (!app.project.layers.length) { toast('Add a character first.'); return; }
        play({ record: true });
      }
    },
  });
  const display = h('div', { class: 'frame-display', id: 'frame-display' });
  const speed = h('button', {
    class: 'toggle',
    title: 'Recording speed: slow motion makes precise puppeteering easier',
    onclick: (e) => popMenu(e.currentTarget, [
      { header: 'Record at' },
      ...[[1, 'Normal speed'], [0.5, 'Half speed'], [0.25, 'Quarter speed']].map(([v, l]) => ({
        label: l, checked: app.settings.recSpeed === v, icon: app.settings.recSpeed === v ? 'key' : null,
        onClick: () => { app.settings.recSpeed = v; buildTransport(); },
      })),
      '-',
      { label: app.settings.countdown ? '✓ Countdown before recording' : 'Countdown before recording', onClick: () => { app.settings.countdown = !app.settings.countdown; } },
    ]),
  }, `${app.settings.recSpeed === 1 ? '1×' : app.settings.recSpeed === 0.5 ? '½×' : '¼×'}`);
  const loopBtn = iconBtn('loop', 'Loop playback', () => {
    app.settings.loop = !app.settings.loop;
    loopBtn.classList.toggle('on', app.settings.loop);
  }, app.settings.loop ? 'on' : '');
  const voiceBtn = iconBtn('mic', 'Record a voice (auto lip-sync)', () => toggleVoiceRecording(), isRecordingVoice() ? 'on' : '');
  el.append(
    iconBtn('start', 'Go to start', () => setFrame(0)),
    iconBtn('prev', 'Previous frame', () => setFrame(app.frame - 1)),
    playBtn,
    iconBtn('next', 'Next frame', () => setFrame(app.frame + 1)),
    recBtn,
    speed,
    display,
    loopBtn,
    h('div', { class: 'ob-sep' }),
    iconBtn('keyplus', 'Add key for the selected part at this frame', keyCurrent),
    iconBtn('keyminus', 'Delete selected key(s)', deleteSelectedKeys),
    h('div', { class: 'ob-sep' }),
    voiceBtn,
    iconBtn('music', 'Import audio (voice, music, sound effect)', importAudioPicker),
    h('div', { class: 'spacer' }),
    iconBtn('plus', 'Zoom timeline in', () => zoomTimeline(1.4), 'small'),
    h('button', { class: 'icon-btn small', title: 'Fit whole timeline', onclick: fitTimeline, html: icon('fit', 18) }),
    iconBtn('minus', 'Zoom timeline out', () => zoomTimeline(1 / 1.4), 'small'),
  );
  updateDisplay();
}

function updateDisplay() {
  const d = document.getElementById('frame-display');
  if (!d || !app.project) return;
  const f = app.playing ? Math.floor(app.frameF) : app.frame;
  d.innerHTML = `<b>${f + 1}</b> / ${app.project.frames}<br>${fmtTime(f)}`;
}

export function initTimeline() {
  tl.canvas = document.getElementById('tl-canvas');
  tl.ctx = tl.canvas.getContext('2d');
  const wrap = tl.canvas.parentElement;
  const resize = () => {
    const r = wrap.getBoundingClientRect();
    tl.dpr = Math.min(2, window.devicePixelRatio || 1);
    tl.w = Math.max(1, r.width);
    tl.h = Math.max(1, r.height);
    tl.canvas.width = Math.round(tl.w * tl.dpr);
    tl.canvas.height = Math.round(tl.h * tl.dpr);
    draw();
  };
  new ResizeObserver(resize).observe(wrap);
  resize();
  tl.canvas.addEventListener('pointerdown', onDown);
  tl.canvas.addEventListener('pointermove', onMove);
  tl.canvas.addEventListener('pointerup', onUp);
  tl.canvas.addEventListener('pointercancel', onUp);
  tl.canvas.addEventListener('wheel', onWheel, { passive: false });
  buildTransport();
  on('frame', () => { if (app.playing) followPlayhead(); updateDisplay(); redrawTimeline(); });
  on('play', buildTransport);
  on('voice', buildTransport);
  on('project', () => { tl.scrollX = 0; tl.scrollY = 0; app.selKeys.clear(); buildTransport(); fitTimeline(); });
  ['changed', 'selection', 'layers', 'parts', 'keys', 'audio'].forEach((ev) => on(ev, () => { updateDisplay(); redrawTimeline(); }));
  void VISEME_INFO;
}
