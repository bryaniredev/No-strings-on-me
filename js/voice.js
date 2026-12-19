// Voice clips: record from the microphone or import audio, then auto lip-sync.
import { app, emit, activeLayer, changed } from './app.js';
import { uid } from './model.js';
import { checkpoint } from './history.js';
import * as audio from './audio.js';
import { analyzeBuffer } from './lipsync.js';
import { readFileAsDataURL } from './storage.js';
import { h, toast } from './ui.js';
import { play, stop, setFrame } from './player.js';

function pickSpeaker() {
  const p = app.project;
  const has = (l) => l && l.parts.some((q) => q.mouth);
  const a = activeLayer();
  if (has(a)) return a.id;
  const any = [...p.layers].reverse().find(has);
  return any ? any.id : null;
}

export async function addAudioClip(dataURL, mime, name, startFrame) {
  const p = app.project;
  const assetId = uid('aud');
  p.assets[assetId] = { type: 'audio', mime, data: dataURL, name };
  let buf;
  try {
    buf = await audio.decodeAsset(p, assetId);
  } catch (e) {
    delete p.assets[assetId];
    throw new Error('Could not decode that audio file.');
  }
  if (!buf) throw new Error('Audio is not supported in this browser.');
  const { vis, lv } = analyzeBuffer(buf, p.fps);
  checkpoint();
  const n = p.audio.length + 1;
  const clip = {
    id: uid('clip'),
    name: name || `Voice ${n}`,
    asset: assetId,
    start: Math.max(0, Math.round(startFrame)),
    duration: buf.duration,
    speaker: pickSpeaker(),
    vis,
    lv,
    volume: 1,
  };
  p.audio.push(clip);
  const end = clip.start + vis.length;
  if (end > p.frames) p.frames = end + Math.round(p.fps / 2);
  app.selectedClipId = clip.id;
  changed('audio');
  emit('audio');
  emit('changed', 'frames');
  if (!clip.speaker) toast('Voice added. To make someone talk: Rig mode → Mouth tool → tap their face.', 5000);
  else toast(`Lip-sync generated for "${p.layers.find((l) => l.id === clip.speaker).name}".`);
  return clip;
}

export function importAudioPicker() {
  const input = document.getElementById('file-audio');
  input.value = '';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      audio.resumeAudio();
      const data = await readFileAsDataURL(file);
      await addAudioClip(data, file.type, file.name.replace(/\.[^.]+$/, '').slice(0, 40), app.frame);
    } catch (e) {
      toast(e.message || 'Could not import that audio.');
    }
  };
  input.click();
}

export async function reanalyzeClip(clip) {
  const buf = await audio.decodeAsset(app.project, clip.asset);
  if (!buf) return;
  checkpoint();
  Object.assign(clip, analyzeBuffer(buf, app.project.fps));
  changed('audio');
  emit('audio');
  toast('Lip-sync regenerated.');
}

export function deleteClip(clip) {
  checkpoint();
  app.project.audio = app.project.audio.filter((c) => c !== clip);
  if (app.selectedClipId === clip.id) app.selectedClipId = null;
  changed('audio');
  emit('audio');
}

// ---------------- recording UI ----------------
let rec = null;
export const isRecordingVoice = () => !!rec;

export async function toggleVoiceRecording() {
  if (rec) return finishVoice();
  await audio.resumeAudio();
  const mic = new audio.MicRecorder();
  try {
    await mic.start();
  } catch (e) {
    toast(e && e.name === 'NotAllowedError' ? 'Microphone permission was denied. Allow it in Settings › Safari › Microphone.' : (e.message || 'Could not start the microphone.'), 5000);
    return;
  }
  const startFrame = app.frame;
  const meter = h('div');
  const time = h('span', { class: 'rec-time' }, '0:00.0');
  const bar = h('div', { class: 'rec-bar' },
    h('span', { class: 'rec-dot' }),
    h('b', null, 'Recording voice'),
    time,
    h('div', { class: 'rec-meter' }, meter),
    h('button', { class: 'btn small danger', onclick: () => cancelVoice() }, 'Cancel'),
    h('button', { class: 'btn small primary', onclick: () => finishVoice() }, 'Stop'));
  document.getElementById('stage-wrap').append(bar);
  rec = { mic, startFrame, bar, raf: 0 };
  const loop = () => {
    if (!rec) return;
    const t = (performance.now() - mic.startedAt) / 1000;
    time.textContent = `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
    meter.style.width = `${Math.min(100, mic.level() * 160)}%`;
    rec.raf = requestAnimationFrame(loop);
  };
  loop();
  // play the scene while recording so the voice can be timed to the action
  if (app.project.layers.length) play();
  emit('voice');
}

function cleanup() {
  if (!rec) return null;
  cancelAnimationFrame(rec.raf);
  rec.bar.remove();
  const r = rec;
  rec = null;
  if (app.playing) stop();
  emit('voice');
  return r;
}

async function finishVoice() {
  const r = cleanup();
  if (!r) return;
  const blob = await r.mic.stop();
  if (!blob || blob.size < 200) { toast('Nothing was recorded.'); return; }
  try {
    const data = await audio.blobToDataURL(blob);
    const clip = await addAudioClip(data, blob.type, null, r.startFrame);
    // the playhead ran on while recording: put it back at the start of the voice so Play hears it
    if (clip) setFrame(clip.start);
  } catch (e) {
    toast(e.message || 'Could not use that recording.');
  }
}

function cancelVoice() {
  const r = cleanup();
  if (r) r.mic.cancel();
}
