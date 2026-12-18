// Export: video (real-time capture with audio via MediaRecorder), single PNG frames, PNG sequences (zip).
import { app } from './app.js';
import { renderFrameTo } from './render.js';
import * as audio from './audio.js';
import { stop as stopPlayback } from './player.js';
import { shareOrDownload, downloadBlob, safeName } from './storage.js';
import { h, modal, toast, selectControl, toggleControl } from './ui.js';

const VIDEO_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function videoSupport() {
  const c = document.createElement('canvas');
  if (!c.captureStream || !window.MediaRecorder) return null;
  return VIDEO_TYPES.find((t) => !MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(t)) || null;
}

function sizeOptions() {
  const p = app.project;
  const opts = [{ value: '1', label: `Stage size (${p.width}×${p.height})` }];
  const ar = p.width / p.height;
  for (const hgt of [720, 1080]) {
    if (hgt !== p.height) opts.push({ value: String(hgt / p.height), label: `${Math.round((hgt * ar) / 2) * 2}×${hgt}` });
  }
  opts.push({ value: String(0.5), label: `Small (${Math.round(p.width / 4) * 2}×${Math.round(p.height / 4) * 2})` });
  return opts;
}

export function exportFramePNG() {
  const p = app.project;
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  renderFrameTo(c, p, app.frame, { qBoost: 1.5 });
  c.toBlob((blob) => {
    c.width = c.height = 0;
    if (!blob) return toast('Could not create the image.');
    const name = `${safeName(p.name)}-frame-${app.frame + 1}.png`;
    // share/download need a fresh tap on iPad, so offer buttons
    modal({
      title: `Frame ${app.frame + 1}`,
      body: h('img', { class: 'export-preview', src: URL.createObjectURL(blob), alt: 'Exported frame' }),
      buttons: [
        { label: 'Download', onClick: () => downloadBlob(blob, name) },
        { label: 'Share / Save', primary: true, onClick: () => shareOrDownload(blob, name, p.name) },
      ],
    });
  }, 'image/png');
}

export function openExportDialog() {
  stopPlayback();
  const p = app.project;
  const mime = videoSupport();
  let scale = 1, withAudio = true;
  const status = h('div', { class: 'form' });
  const body = h('div', { class: 'form' },
    mime
      ? h('p', null, `Your cartoon plays once in real time while it is recorded (${(p.frames / p.fps).toFixed(1)} s). Format: ${mime.startsWith('video/mp4') ? 'MP4' : 'WebM'}.`)
      : h('p', null, 'This browser cannot record video directly. You can export every frame as PNG images in a .zip instead.'),
    selectControl('Size', sizeOptions(), '1', (v) => { scale = parseFloat(v); }),
    mime ? toggleControl('Include voices & sound', withAudio, (v) => { withAudio = v; }) : null,
    status);
  const m = modal({
    title: 'Export',
    body,
    wide: false,
    buttons: [
      { label: 'PNG frames (.zip)', onClick: () => { exportPngSequence(scale, status); return false; } },
      mime ? { label: 'Export video', primary: true, onClick: () => { exportVideo(mime, scale, withAudio, status, m); return false; } } : null,
    ].filter(Boolean),
  });
}

async function exportVideo(mime, scale, withAudio, status, m) {
  const p = app.project;
  if (status.dataset.busy) return;
  status.dataset.busy = '1';
  const W = Math.round((p.width * scale) / 2) * 2, H = Math.round((p.height * scale) / 2) * 2;
  const canvas = h('canvas', { class: 'export-preview' });
  canvas.width = W;
  canvas.height = H;
  const bar = h('div');
  const label = h('div', { class: 'help-text' }, 'Recording…');
  status.innerHTML = '';
  status.append(canvas, h('div', { class: 'progress' }, bar), label);
  renderFrameTo(canvas, p, 0);

  let ac = null, dest = null;
  try {
    ac = await audio.resumeAudio();
    if (withAudio && ac && p.audio.length) {
      await audio.decodeAllAudio(p);
      dest = ac.createMediaStreamDestination();
    }
  } catch (e) { dest = null; }

  const stream = canvas.captureStream(p.fps);
  if (dest) dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  let rec;
  try {
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.round(6e6 * scale * scale) + 2e6 });
  } catch (e) {
    rec = new MediaRecorder(stream);
  }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((res) => { rec.onstop = res; });
  rec.start(500);
  const clips = audio.playClips(p, 0, 1, dest || undefined);
  const useAudioClock = !!(ac && clips.t0 != null);
  const t0 = useAudioClock ? clips.t0 : performance.now() / 1000;
  const now = () => (useAudioClock ? ac.currentTime : performance.now() / 1000);
  const track = stream.getVideoTracks()[0];
  let cancelled = false;
  await new Promise((resolve) => {
    const loop = () => {
      if (!status.isConnected) { cancelled = true; resolve(); return; } // dialog closed: stop
      const f = Math.max(0, (now() - t0) * p.fps);
      if (f >= p.frames) { renderFrameTo(canvas, p, p.frames - 1); resolve(); return; }
      renderFrameTo(canvas, p, f);
      if (track && track.requestFrame) track.requestFrame();
      bar.style.width = `${(f / p.frames) * 100}%`;
      label.textContent = `Recording… ${Math.floor(f / p.fps)} / ${Math.ceil(p.frames / p.fps)} s`;
      requestAnimationFrame(loop);
    };
    loop();
  });
  await new Promise((r) => setTimeout(r, 250));
  clips.stop();
  rec.stop();
  await done;
  stream.getTracks().forEach((t) => t.stop());
  delete status.dataset.busy;
  if (cancelled) return;
  const type = (rec.mimeType || mime).split(';')[0];
  const blob = new Blob(chunks, { type });
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  const name = `${safeName(p.name)}.${ext}`;
  const url = URL.createObjectURL(blob);
  status.innerHTML = '';
  status.append(
    h('video', { class: 'export-preview', src: url, controls: true, playsinline: true }),
    h('p', { class: 'help-text' }, `${(blob.size / 1e6).toFixed(1)} MB · ${W}×${H}`),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: () => shareOrDownload(blob, name, p.name) }, 'Share / Save to Photos'),
      h('button', { class: 'btn', onclick: () => downloadBlob(blob, name) }, 'Download')));
  void m;
}

// ---------------- PNG sequence in a store-only zip ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(8, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, f.data.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, f.data.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const csize = central.reduce((s, a) => s + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

async function exportPngSequence(scale, status) {
  const p = app.project;
  if (status.dataset.busy) return;
  status.dataset.busy = '1';
  const W = Math.round(p.width * scale), H = Math.round(p.height * scale);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const bar = h('div');
  const label = h('div', { class: 'help-text' });
  status.innerHTML = '';
  status.append(h('div', { class: 'progress' }, bar), label);
  const files = [];
  for (let f = 0; f < p.frames; f++) {
    if (!status.isConnected) { c.width = c.height = 0; delete status.dataset.busy; return; } // dialog closed
    renderFrameTo(c, p, f);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    files.push({ name: `frame_${String(f + 1).padStart(5, '0')}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
    bar.style.width = `${((f + 1) / p.frames) * 100}%`;
    label.textContent = `Frame ${f + 1} / ${p.frames}`;
    if (f % 4 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  c.width = c.height = 0;
  const zip = makeZip(files);
  const name = `${safeName(p.name)}-frames.zip`;
  label.textContent = `Done: ${p.frames} frames, ${(zip.size / 1e6).toFixed(1)} MB`;
  status.append(h('div', { class: 'row' },
    h('button', { class: 'btn primary', onclick: () => shareOrDownload(zip, name, p.name) }, 'Share / Save'),
    h('button', { class: 'btn', onclick: () => downloadBlob(zip, name) }, 'Download')));
  delete status.dataset.busy;
}
