// Automatic lip-sync: analyses a voice recording and produces one mouth shape (viseme) per frame.
// Pure functions (no DOM) so it can be unit-tested in Node.
//
// Output: { vis: 'XXAAEEOO...', lv: '0013579...' }  (one char per animation frame)
//   vis = viseme code (see mouth.js), lv = loudness 0-9 used to scale how wide the mouth opens.

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[i];
}

export function extractFeatures(samples, sampleRate, fps) {
  const hop = sampleRate / fps;
  const nFrames = Math.max(1, Math.ceil(samples.length / hop));
  const N = sampleRate > 30000 ? 2048 : sampleRate > 15000 ? 1024 : 512;
  const hann = new Float32Array(N);
  for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const re = new Float32Array(N), im = new Float32Array(N);
  const binHz = sampleRate / N;
  const nyq = sampleRate / 2;
  const bin = (hz) => Math.max(1, Math.min(N / 2 - 1, Math.round(Math.min(hz, nyq - binHz) / binHz)));
  const L0 = bin(150), L1 = bin(1000), M1 = bin(2600), H1 = bin(7500);
  const feats = [];
  for (let f = 0; f < nFrames; f++) {
    const a = Math.floor(f * hop), b = Math.min(samples.length, Math.floor((f + 1) * hop));
    let sum = 0, zc = 0, cnt = 0, prev = samples[a] || 0;
    for (let i = a; i < b; i++) {
      const s = samples[i];
      sum += s * s;
      if (i > a && (s >= 0) !== (prev >= 0)) zc++;
      prev = s;
      cnt++;
    }
    const rms = cnt ? Math.sqrt(sum / cnt) : 0;
    const start = Math.round((f + 0.5) * hop - N / 2);
    for (let i = 0; i < N; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < samples.length ? samples[idx] * hann[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    let eLow = 0, eMid = 0, eHi = 0, cNum = 0;
    for (let k = L0; k < H1; k++) {
      const m = re[k] * re[k] + im[k] * im[k];
      if (k < L1) { eLow += m; cNum += m * k * binHz; }
      else if (k < M1) eMid += m;
      else eHi += m;
    }
    feats.push({
      rms,
      zcr: cnt ? (zc / cnt) * sampleRate : 0, // zero crossings per second
      eLow, eMid, eHi,
      cLow: eLow > 0 ? cNum / eLow : 0, // spectral centroid of the low band (~ first formant)
    });
  }
  return feats;
}

export function classify(feats) {
  const sorted = feats.map((f) => f.rms).sort((a, b) => a - b);
  const peak = percentile(sorted, 0.97);
  let floor = percentile(sorted, 0.12);
  floor = Math.min(floor * 1.3, peak * 0.22);
  const span = Math.max(1e-6, peak - floor);
  const silentClip = peak < 0.004;
  const levels = feats.map((f) => (silentClip ? 0 : Math.max(0, Math.min(1, (f.rms - floor) / span))));

  // Rank of the low-band centroid (~first formant) among voiced frames adapts to the speaker's voice:
  // high = open vowels (ah), low = closed vowels (ee, oo).
  const voiced = feats.filter((f, i) => levels[i] >= 0.1).map((f) => f.cLow).sort((a, b) => a - b);
  const rankOf = (c) => {
    if (!voiced.length) return 0.5;
    let lo = 0, hi = voiced.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (voiced[m] < c) lo = m + 1; else hi = m; }
    return lo / voiced.length;
  };

  const raw = feats.map((f, i) => {
    const lv = levels[i];
    if (lv < 0.1) return 'X';
    const tot = f.eLow + f.eMid + f.eHi + 1e-12;
    const hiR = f.eHi / tot;
    const c = f.cLow;
    // sibilants & fricatives (s, z, sh, ch, f, v, th): noisy high-frequency energy
    if (hiR > 0.45 && f.zcr > 3500) return 'E';
    if (hiR > 0.3 && f.zcr > 3000) return 'F';
    const rank = rankOf(c);
    if (c > 720 || rank > 0.62) return lv > 0.35 ? 'A' : 'L';
    if (c < 300 || rank < 0.35) {
      if (hiR > 0.1) return 'E'; // ee, i
      return lv > 0.45 ? 'O' : 'U'; // oh, oo
    }
    if (hiR > 0.15) return 'E';
    if (lv > 0.55) return 'A';
    if (hiR < 0.05 && c < 500) return 'O';
    return 'L';
  });

  // brief dips between sounds read as lips closing (m, b, p)
  for (let i = 1; i < raw.length - 1; i++) {
    if (raw[i] === 'X') {
      let j = i;
      while (j < raw.length && raw[j] === 'X') j++;
      if (j < raw.length && j - i <= 2 && raw[i - 1] !== 'X') for (let k = i; k < j; k++) raw[k] = 'M';
      i = j;
    }
  }

  // smooth: remove single-frame flickers (keep closures)
  const vis = raw.slice();
  for (let i = 1; i < vis.length - 1; i++) {
    const a = raw[i - 1], b = raw[i + 1];
    if (raw[i] !== a && raw[i] !== b && raw[i] !== 'M' && a !== 'X' && b !== 'X') {
      vis[i] = a !== 'M' ? a : b !== 'M' ? b : raw[i];
    }
  }
  const lv = levels.map((l) => String(Math.round(l * 9))).join('');
  return { vis: vis.join(''), lv };
}

export function analyzeSamples(samples, sampleRate, fps) {
  return classify(extractFeatures(samples, sampleRate, fps));
}

export function mixToMono(audioBuffer) {
  const n = audioBuffer.length, ch = audioBuffer.numberOfChannels;
  if (ch === 1) return audioBuffer.getChannelData(0);
  const out = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = audioBuffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] / ch;
  }
  return out;
}

export function analyzeBuffer(audioBuffer, fps) {
  return analyzeSamples(mixToMono(audioBuffer), audioBuffer.sampleRate, fps);
}
