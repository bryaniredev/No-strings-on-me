// "Watch": plays the cartoon full screen with sound, like a slideshow. Tap the picture to pause.
import { app } from './app.js';
import * as audio from './audio.js';
import { renderFrameTo } from './render.js';
import { stop as stopEditorPlayback } from './player.js';
import { requestRender } from './editor.js';
import { icon } from './icons.js';
import { h } from './ui.js';

let st = null;

const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }

function enterFullscreen(el) {
  try {
    const fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!fn) return;
    const r = fn.call(el);
    if (r && r.catch) r.catch(() => {});
  } catch (e) { /* not allowed: the overlay still covers the app */ }
}

function exitFullscreen() {
  try {
    if (!fsElement()) return;
    const fn = document.exitFullscreen || document.webkitExitFullscreen;
    const r = fn && fn.call(document);
    if (r && r.catch) r.catch(() => {});
  } catch (e) { /* ignore */ }
}

export const isWatching = () => !!st;

export function openWatch() {
  const p = app.project;
  if (!p || st) return;
  stopEditorPlayback();
  audio.resumeAudio(); // must run inside the tap
  const canvas = h('canvas', { class: 'watch-canvas' });
  const big = h('div', { class: 'watch-big', html: icon('play', 54) });
  const playBtn = h('button', { class: 'watch-btn', 'aria-label': 'Play / pause' });
  const restartBtn = h('button', { class: 'watch-btn', 'aria-label': 'Play from the start', html: icon('start', 26) });
  const loopBtn = h('button', { class: 'watch-btn small', 'aria-label': 'Loop', title: 'Loop', html: icon('loop', 22) });
  const fill = h('div', { class: 'watch-fill' });
  const bar = h('div', { class: 'watch-bar' }, h('div', { class: 'watch-track' }, fill));
  const time = h('div', { class: 'watch-time' });
  const closeBtn = h('button', { class: 'watch-btn watch-close', 'aria-label': 'Close', title: 'Close (Esc)', html: icon('x', 26) });
  const again = h('button', { class: 'btn primary' }, 'Play again');
  const done = h('button', { class: 'btn' }, 'Close');
  const endCard = h('div', { class: 'watch-end' }, h('div', { class: 'watch-end-title' }, p.name || 'The end'), h('div', { class: 'row' }, again, done));
  const root = h('div', { class: 'watch', role: 'dialog', 'aria-label': 'Watch cartoon' },
    canvas, big, endCard, closeBtn,
    h('div', { class: 'watch-controls' }, playBtn, restartBtn, bar, time, loopBtn));
  document.body.append(root);
  st = {
    p, root, canvas, big, playBtn, loopBtn, fill, time, endCard,
    frame: 0, playing: false, loop: false, handle: null, start: 0, t0: 0, raf: 0, idleTimer: 0, wasFs: false,
  };
  enterFullscreen(root);

  const onResize = () => sizeCanvas();
  const onFs = () => {
    if (fsElement()) st.wasFs = true;
    else if (st.wasFs) closeWatch(); // left full screen with the system gesture / Esc
  };
  const onKey = (e) => {
    e.stopImmediatePropagation();
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); closeWatch(); } else if (k === ' ' || k === 'Enter' || k === 'k') { e.preventDefault(); toggle(); } else if (k === 'ArrowLeft') seek(st.frame - st.p.fps * 2);
    else if (k === 'ArrowRight') seek(st.frame + st.p.fps * 2);
    else if (k === 'Home') seek(0);
  };
  st.cleanup = () => {
    window.removeEventListener('resize', onResize);
    document.removeEventListener('fullscreenchange', onFs);
    document.removeEventListener('webkitfullscreenchange', onFs);
    window.removeEventListener('keydown', onKey, true);
  };
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);
  window.addEventListener('keydown', onKey, true);

  // tap the picture: pause / play
  canvas.addEventListener('pointerup', (e) => { e.preventDefault(); toggle(); });
  root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') wake(); });
  root.addEventListener('pointerdown', wake);
  playBtn.onclick = () => toggle();
  restartBtn.onclick = () => { seek(0); if (!st.playing) play(); };
  loopBtn.onclick = () => { st.loop = !st.loop; loopBtn.classList.toggle('on', st.loop); };
  closeBtn.onclick = () => closeWatch();
  done.onclick = () => closeWatch();
  again.onclick = () => { seek(0); play(); };
  // scrub on the progress bar
  let scrubbing = false;
  const scrubTo = (e) => {
    const r = bar.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    seek(t * (st.p.frames - 1));
  };
  bar.addEventListener('pointerdown', (e) => { scrubbing = true; try { bar.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } scrubTo(e); });
  bar.addEventListener('pointermove', (e) => { if (scrubbing) scrubTo(e); });
  const endScrub = () => { scrubbing = false; };
  bar.addEventListener('pointerup', endScrub);
  bar.addEventListener('pointercancel', endScrub);

  sizeCanvas();
  play();
}

function sizeCanvas() {
  if (!st) return;
  const r = st.root.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let w = Math.round(r.width * dpr), hh = Math.round(r.height * dpr);
  const cap = 2560 / Math.max(w, hh);
  if (cap < 1) { w = Math.round(w * cap); hh = Math.round(hh * cap); }
  st.canvas.width = Math.max(2, w);
  st.canvas.height = Math.max(2, hh);
  draw();
}

function draw() {
  renderFrameTo(st.canvas, st.p, st.frame);
  const total = st.p.frames / st.p.fps;
  st.fill.style.width = `${(st.frame / Math.max(1, st.p.frames - 1)) * 100}%`;
  st.time.textContent = `${fmt(st.frame / st.p.fps)} / ${fmt(total)}`;
}

function updateButtons() {
  st.playBtn.innerHTML = icon(st.playing ? 'pause' : 'play', 28);
  st.big.classList.toggle('show', !st.playing && !st.root.classList.contains('ended'));
}

function wake() {
  if (!st) return;
  st.root.classList.remove('idle');
  clearTimeout(st.idleTimer);
  if (st.playing) st.idleTimer = setTimeout(() => { if (st && st.playing) st.root.classList.add('idle'); }, 2500);
}

function play() {
  if (!st || st.playing) return;
  audio.resumeAudio();
  if (st.frame >= st.p.frames - 1) st.frame = 0;
  st.root.classList.remove('ended');
  st.playing = true;
  st.start = st.frame;
  st.handle = audio.playClips(st.p, st.frame, 1);
  st.t0 = st.handle.t0 != null ? st.handle.t0 : audio.audioTime();
  updateButtons();
  wake();
  const tick = () => {
    if (!st || !st.playing) return;
    let f = st.start + Math.max(0, audio.audioTime() - st.t0) * st.p.fps;
    if (f >= st.p.frames - 1) {
      if (st.loop) {
        st.handle.stop();
        st.frame = 0;
        st.start = 0;
        st.handle = audio.playClips(st.p, 0, 1);
        st.t0 = st.handle.t0 != null ? st.handle.t0 : audio.audioTime();
        f = 0;
      } else {
        st.frame = st.p.frames - 1;
        pause();
        st.root.classList.add('ended');
        st.root.classList.remove('idle');
        updateButtons();
        draw();
        return;
      }
    }
    st.frame = f;
    draw();
    st.raf = requestAnimationFrame(tick);
  };
  st.raf = requestAnimationFrame(tick);
}

function pause() {
  if (!st || !st.playing) return;
  st.playing = false;
  cancelAnimationFrame(st.raf);
  if (st.handle) st.handle.stop();
  st.handle = null;
  audio.holdPlaybackSession(false);
  st.root.classList.remove('idle');
  clearTimeout(st.idleTimer);
  updateButtons();
}

function toggle() {
  if (!st) return;
  if (st.playing) pause();
  else play();
}

function seek(f) {
  if (!st) return;
  const was = st.playing;
  if (was) pause();
  st.frame = Math.max(0, Math.min(st.p.frames - 1, f));
  st.root.classList.remove('ended');
  draw();
  updateButtons();
  if (was) play();
}

export function closeWatch() {
  if (!st) return;
  pause();
  st.cleanup();
  clearTimeout(st.idleTimer);
  exitFullscreen();
  st.root.remove();
  st = null;
  requestRender();
}
