// Playback clock (driven by the audio clock so the mouth stays in sync) and live recording.
import { app, emit, changed } from './app.js';
import * as audio from './audio.js';
import { checkpoint } from './history.js';
import { puppet } from './tools/puppet.js';

let raf = 0;
let clock = null;
let handle = null;
let lastRecFrame = -1;
let countdownTimer = null;

export function setFrame(f) {
  const p = app.project;
  if (!p) return;
  f = Math.max(0, Math.min(p.frames - 1, Math.round(f)));
  if (app.playing) stop();
  app.frame = f;
  app.frameF = f;
  emit('frame');
}

export function togglePlay() {
  if (app.playing || app.countdown) stop();
  else play();
}

function startClock(startFrame, rate) {
  const p = app.project;
  handle = audio.playClips(p, startFrame, rate);
  clock = { start: startFrame, rate, t0: handle.t0 != null ? handle.t0 : audio.audioTime() };
}

export function play({ record = false } = {}) {
  const p = app.project;
  if (!p || app.playing || app.countdown) return;
  audio.resumeAudio(); // must happen inside the tap
  let start = app.frame;
  if (!record && start >= p.frames - 1) start = 0;
  if (record && start >= p.frames - 1) start = 0;
  const begin = () => {
    app.countdown = 0;
    app.playing = true;
    app.recording = record;
    app.frame = start;
    app.frameF = start;
    lastRecFrame = -1;
    startClock(start, record ? app.settings.recSpeed : 1);
    emit('play');
    raf = requestAnimationFrame(tick);
  };
  if (record) {
    checkpoint();
    if (app.settings.countdown) {
      app.countdown = 3;
      emit('play');
      emit('frame');
      const step = () => {
        app.countdown--;
        emit('frame');
        if (app.countdown <= 0) begin();
        else countdownTimer = setTimeout(step, 700);
      };
      countdownTimer = setTimeout(step, 700);
      return;
    }
  }
  begin();
}

function tick() {
  const p = app.project;
  if (!app.playing) return;
  const el = Math.max(0, audio.audioTime() - clock.t0);
  let f = clock.start + el * p.fps * clock.rate;
  if (f >= p.frames) {
    if (app.settings.loop && !app.recording) {
      handle.stop();
      startClock(0, 1);
      f = 0;
    } else {
      app.frameF = p.frames - 1;
      stop();
      return;
    }
  }
  app.frameF = f;
  app.frame = Math.floor(f);
  if (app.recording) {
    const rf = Math.min(p.frames - 1, Math.round(f));
    if (rf !== lastRecFrame) {
      lastRecFrame = rf;
      puppet.onRecordTick(rf);
    }
  }
  emit('frame');
  raf = requestAnimationFrame(tick);
}

export function stop() {
  if (app.countdown) {
    clearTimeout(countdownTimer);
    app.countdown = 0;
    emit('play');
    emit('frame');
    return;
  }
  if (!app.playing) return;
  cancelAnimationFrame(raf);
  handle && handle.stop();
  handle = null;
  audio.holdPlaybackSession(false);
  const wasRec = app.recording;
  app.playing = false;
  app.recording = false;
  const p = app.project;
  app.frame = Math.max(0, Math.min(p.frames - 1, Math.round(app.frameF)));
  app.frameF = app.frame;
  if (wasRec) {
    puppet.onRecordStop();
    changed('keys');
    emit('keys');
  }
  emit('play');
  emit('frame');
}
