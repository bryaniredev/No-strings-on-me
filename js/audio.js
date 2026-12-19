// Audio engine: decoding, playback in sync with the timeline, and microphone recording.
let ctx = null;
const buffers = new Map(); // assetId -> AudioBuffer
const peaksCache = new Map(); // assetId -> Float32Array (peak per 1/100 s)

export function audioCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
}

// ---- iPad / iPhone audio session ----
// Safari treats Web Audio as "ambient" sound by default, so it goes silent while the device is
// muted (the bell in Control Center / the side switch). Asking for the "playback" session makes it
// behave like a video player instead. Older iOS without the Audio Session API gets the classic
// workaround: a silent looping <audio> element held while we play.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let micActive = false;
let silentEl = null;

function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch (e) { /* unsupported */ }
}

function silentWavURL() {
  const sr = 8000, n = sr / 2;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  w(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

// Keep the "playback" session while something plays (only needed on iOS without navigator.audioSession).
export function holdPlaybackSession(on) {
  if (!isIOS || navigator.audioSession) return;
  if (on) {
    if (!silentEl) {
      silentEl = new Audio(silentWavURL());
      silentEl.loop = true;
      silentEl.setAttribute('playsinline', '');
    }
    const pr = silentEl.play();
    if (pr && pr.catch) pr.catch(() => {});
  } else if (silentEl) silentEl.pause();
}

// Call this directly inside a tap handler before playing anything.
export async function resumeAudio() {
  if (!micActive) {
    setSession('playback');
    holdPlaybackSession(true);
  }
  const c = audioCtx();
  if (c && c.state !== 'running') {
    try { await c.resume(); } catch (e) { /* ignore */ }
  }
  return c;
}

// After the microphone was used, iOS may leave the old context in a quiet "voice" mode or at the
// wrong sample rate. Start a fresh one (decoded buffers work with any context).
function freshContextAfterMic() {
  micActive = false;
  setSession('playback');
  if (ctx) {
    const old = ctx;
    ctx = null;
    try { old.close(); } catch (e) { /* ignore */ }
  }
}

export function dataURLToArrayBuffer(dataURL) {
  const comma = dataURL.indexOf(',');
  const b64 = dataURL.slice(comma + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function blobToDataURL(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

function decode(c, ab) {
  return new Promise((res, rej) => {
    const p = c.decodeAudioData(ab, res, rej);
    if (p && p.then) p.then(res, rej);
  });
}

export async function decodeAsset(project, assetId) {
  if (buffers.has(assetId)) return buffers.get(assetId);
  const a = project.assets[assetId];
  if (!a) return null;
  const c = audioCtx();
  if (!c) return null;
  const buf = await decode(c, dataURLToArrayBuffer(a.data));
  buffers.set(assetId, buf);
  return buf;
}

export const getBuffer = (assetId) => buffers.get(assetId) || null;

export async function decodeAllAudio(project) {
  for (const clip of project.audio) {
    try { await decodeAsset(project, clip.asset); } catch (e) { console.warn('audio decode failed', e); }
  }
}

export function getPeaks(assetId) {
  if (peaksCache.has(assetId)) return peaksCache.get(assetId);
  const buf = buffers.get(assetId);
  if (!buf) return null;
  const step = Math.max(1, Math.floor(buf.sampleRate / 100));
  const n = Math.ceil(buf.length / step);
  const out = new Float32Array(n);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.min(d.length, (i + 1) * step);
    for (let j = i * step; j < end; j += 4) {
      const v = Math.abs(d[j]);
      if (v > m) m = v;
    }
    out[i] = m;
  }
  peaksCache.set(assetId, out);
  return out;
}

// Start playing every clip from `startFrame`. Returns { t0, stop() }.
export function playClips(project, startFrame, rate = 1, destination = null) {
  const c = audioCtx();
  const sources = [];
  if (!c) return { t0: null, stop() {} };
  const t0 = c.currentTime + 0.03;
  const startSec = startFrame / project.fps;
  for (const clip of project.audio) {
    if (clip.muted) continue;
    const buf = buffers.get(clip.asset);
    if (!buf) continue;
    const clipStart = clip.start / project.fps;
    let offset = startSec - clipStart;
    let when = t0;
    if (offset < 0) { when = t0 - offset / rate; offset = 0; }
    if (offset >= buf.duration) continue;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = c.createGain();
    g.gain.value = clip.volume == null ? 1 : clip.volume;
    src.connect(g);
    g.connect(destination || c.destination);
    try { src.start(when, offset); } catch (e) { continue; }
    sources.push(src);
  }
  return {
    t0,
    stop() {
      for (const s of sources) { try { s.stop(); } catch (e) { /* already stopped */ } }
    },
  };
}

export const audioTime = () => (ctx ? ctx.currentTime : performance.now() / 1000);

// ---------------- microphone ----------------
export class MicRecorder {
  async start() {
    if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Recording is not supported in this browser.');
    micActive = true;
    setSession('play-and-record');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      micActive = false;
      setSession('playback');
      throw e;
    }
    const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    this.rec = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.startedAt = performance.now();
    this.rec.start(250);
    // live level meter, on its own context so the playback context is never tied to the mic
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.mctx = new AC();
      if (this.mctx.state !== 'running') this.mctx.resume().catch(() => {});
      const srcNode = this.mctx.createMediaStreamSource(this.stream);
      this.analyser = this.mctx.createAnalyser();
      this.analyser.fftSize = 512;
      srcNode.connect(this.analyser);
      this.levelBuf = new Float32Array(this.analyser.fftSize);
    } catch (e) { this.analyser = null; }
  }

  level() {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.levelBuf);
    let m = 0;
    for (const v of this.levelBuf) m = Math.max(m, Math.abs(v));
    return m;
  }

  release() {
    this.stream && this.stream.getTracks().forEach((t) => t.stop());
    if (this.mctx) { try { this.mctx.close(); } catch (e) { /* ignore */ } this.mctx = null; }
    this.analyser = null;
    freshContextAfterMic();
  }

  stop() {
    return new Promise((res) => {
      if (!this.rec) { this.release(); return res(null); }
      this.rec.onstop = () => {
        const type = this.rec.mimeType || (this.chunks[0] && this.chunks[0].type) || 'audio/mp4';
        const blob = new Blob(this.chunks, { type });
        this.release();
        res(blob);
      };
      this.rec.stop();
    });
  }

  cancel() {
    try { this.rec && this.rec.stop(); } catch (e) { /* ignore */ }
    this.release();
  }
}
