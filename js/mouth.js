// Procedural cartoon mouths. A mouth sits on a part:
//   { x, y, w, h, rot, view, facing, style, line, inner, patch, patchOn }
// view 'front' (default): (x, y) is the middle of the mouth, w its width.
// view 'side' (a character seen in profile): (x, y) is the front of the lips on the edge of the face,
//   facing 1 = looking right (-1 left) in the part's own drawing, w how far the mouth reaches back
//   into the face, h how far it opens. The jaw drops open at the edge like a real side view.
// Viseme codes (one character per frame in lip-sync tracks):
//   X rest  M closed (M/B/P)  A wide open  E wide w/ teeth  O round  U small round  F lip under teeth  L open, tongue
export const VISEME_INFO = {
  X: { name: 'Rest', open: 0, wide: 0.72, round: 0, teeth: 0, tongue: 0, smile: 0.18 },
  M: { name: 'M B P', open: 0, wide: 0.6, round: 0, teeth: 0, tongue: 0, smile: 0.02, pressed: 1 },
  A: { name: 'A I', open: 1, wide: 0.86, round: 0.15, teeth: 0.3, tongue: 0.9 },
  E: { name: 'E S', open: 0.42, wide: 1, round: 0, teeth: 0.75, tongue: 0.2 },
  O: { name: 'O', open: 0.8, wide: 0.52, round: 1, teeth: 0, tongue: 0.5 },
  U: { name: 'U W Q', open: 0.38, wide: 0.32, round: 1, teeth: 0, tongue: 0 },
  F: { name: 'F V', open: 0.3, wide: 0.74, round: 0, teeth: 1, tongue: 0, lipIn: 1 },
  L: { name: 'L D T', open: 0.55, wide: 0.78, round: 0.1, teeth: 0.45, tongue: 0.8, tongueUp: 1 },
};
export const VISEME_CODES = Object.keys(VISEME_INFO);

export const MOUTH_STYLES = [
  { id: 'cartoon', name: 'Cartoon' },
  { id: 'flat', name: 'Paper cut-out' },
  { id: 'line', name: 'Simple line' },
];

// Proportions of a side mouth relative to a front one of the same face.
export const SIDE_DEPTH = 0.55;

export function createMouth(x, y, w = 70, view = 'front', facing = 1) {
  return {
    x, y, w, h: view === 'side' ? w * 0.95 : w * 0.62, rot: 0,
    view, facing: facing < 0 ? -1 : 1,
    style: 'cartoon',
    line: '#1b1010',
    inner: '#4a0f14',
    patch: '#f4c79a',
    patchOn: false,
  };
}

const sideOf = (m) => (m.facing < 0 ? -1 : 1);

// The mouth's box in its own (rotated) coordinates: [x0, y0, x1, y1]. Used for handles and hit tests.
export function mouthBox(m) {
  if (m.view === 'side') {
    const f = sideOf(m);
    const back = -f * m.w, front = f * m.w * 0.22;
    return [Math.min(back, front), -m.h * 0.5, Math.max(back, front), m.h * 0.9];
  }
  return [-m.w / 2, -m.h / 2, m.w / 2, m.h / 2];
}

// ---------------- skin patch (hides a mouth drawn in the artwork) ----------------
function patchEllipse(m) {
  if (m.view === 'side') return { cx: -sideOf(m) * m.w * 0.45, cy: m.h * 0.12, rx: m.w * 0.55, ry: m.h * 0.42 };
  return { cx: 0, cy: m.h * 0.12, rx: m.w * 0.6, ry: m.h * 0.62 };
}

let patchCanvas = null;
// Paints the patch only where the part itself has pixels, so it never spills past the face
// (important for side views, where the mouth sits right on the edge). `cache` is the part's
// cached bitmap { canvas, x, y, s } from render.js; without it the patch is a plain oval.
function drawPatch(ctx, m, cache) {
  const e = patchEllipse(m);
  const r = ((m.rot || 0) * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  if (!cache || typeof document === 'undefined') {
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(r);
    ctx.fillStyle = m.patch;
    ctx.beginPath();
    ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const lx = e.cx + Math.cos(a) * e.rx, ly = e.cy + Math.sin(a) * e.ry;
    const X = m.x + lx * cs - ly * sn, Y = m.y + lx * sn + ly * cs;
    x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
  }
  const c = cache;
  const ix0 = Math.max(0, Math.floor((x0 - c.x) * c.s) - 1), iy0 = Math.max(0, Math.floor((y0 - c.y) * c.s) - 1);
  const ix1 = Math.min(c.canvas.width, Math.ceil((x1 - c.x) * c.s) + 1), iy1 = Math.min(c.canvas.height, Math.ceil((y1 - c.y) * c.s) + 1);
  const iw = ix1 - ix0, ih = iy1 - iy0;
  if (iw <= 0 || ih <= 0) return;
  if (!patchCanvas) patchCanvas = document.createElement('canvas');
  if (patchCanvas.width < iw || patchCanvas.height < ih) {
    patchCanvas.width = Math.max(iw, patchCanvas.width);
    patchCanvas.height = Math.max(ih, patchCanvas.height);
  }
  const p = patchCanvas.getContext('2d');
  p.setTransform(1, 0, 0, 1, 0, 0);
  p.globalCompositeOperation = 'source-over';
  p.clearRect(0, 0, iw, ih);
  p.drawImage(c.canvas, ix0, iy0, iw, ih, 0, 0, iw, ih);
  p.globalCompositeOperation = 'source-in'; // the part's shape, in skin colour
  p.fillStyle = m.patch;
  p.fillRect(0, 0, iw, ih);
  p.globalCompositeOperation = 'destination-in'; // ...only inside the oval
  p.setTransform(c.s, 0, 0, c.s, -c.x * c.s - ix0, -c.y * c.s - iy0);
  p.translate(m.x, m.y);
  p.rotate(r);
  p.beginPath();
  p.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
  p.fillStyle = '#000';
  p.fill();
  p.setTransform(1, 0, 0, 1, 0, 0);
  p.globalCompositeOperation = 'source-over';
  ctx.drawImage(patchCanvas, 0, 0, iw, ih, c.x + ix0 / c.s, c.y + iy0 / c.s, iw / c.s, ih / c.s);
}

function lipsPath(ctx, hw, top, bottom, round) {
  // closed mouth-opening shape from (-hw,0) to (hw,0): upper curve to `top`, lower curve to `bottom`
  if (round > 0.6) {
    const ry = (bottom - top) / 2;
    ctx.ellipse(0, top + ry, hw, ry, 0, 0, Math.PI * 2);
    return;
  }
  ctx.moveTo(-hw, 0);
  ctx.bezierCurveTo(-hw * 0.55, top * 1.15, hw * 0.55, top * 1.15, hw, 0);
  ctx.bezierCurveTo(hw * (0.75 - round * 0.3), bottom * 1.3, -hw * (0.75 - round * 0.3), bottom * 1.3, -hw, 0);
  ctx.closePath();
}

// ctx must already be transformed into the owning part's world space.
// opts.partCache: the part's cached bitmap (lets the skin patch follow the face's shape).
export function drawMouth(ctx, mouth, code = 'X', level = 1, opts = {}) {
  const v = VISEME_INFO[code] || VISEME_INFO.X;
  if (mouth.patchOn && mouth.patch) drawPatch(ctx, mouth, opts.partCache);
  if (mouth.view === 'side') { drawSideMouth(ctx, mouth, v, level); return; }
  const w = mouth.w, h = mouth.h;
  ctx.save();
  ctx.translate(mouth.x, mouth.y);
  if (mouth.rot) ctx.rotate((mouth.rot * Math.PI) / 180);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const lw = Math.max(1.5, h * (mouth.style === 'line' ? 0.09 : 0.075));
  const hw = (w / 2) * v.wide;
  const open = v.open * (0.55 + 0.45 * Math.min(1, Math.max(0, level)));

  if (open < 0.05) {
    ctx.strokeStyle = mouth.line;
    ctx.lineWidth = v.pressed ? lw * 1.5 : lw;
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.quadraticCurveTo(0, h * v.smile, hw, 0);
    ctx.stroke();
    if (v.pressed && mouth.style === 'cartoon') {
      ctx.lineWidth = lw * 0.8;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.25, h * 0.16);
      ctx.quadraticCurveTo(0, h * 0.22, hw * 0.25, h * 0.16);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const oh = h * open;
  const top = -oh * 0.32;
  const bottom = oh * 0.68;

  if (mouth.style === 'line') {
    ctx.fillStyle = mouth.line;
    ctx.beginPath();
    lipsPath(ctx, hw, top, bottom, v.round);
    ctx.fill();
    ctx.restore();
    return;
  }

  // mouth cavity
  ctx.beginPath();
  lipsPath(ctx, hw, top, bottom, v.round);
  ctx.fillStyle = mouth.style === 'flat' ? '#120808' : mouth.inner;
  ctx.fill();

  if (mouth.style === 'cartoon') {
    ctx.save();
    ctx.beginPath();
    lipsPath(ctx, hw, top, bottom, v.round);
    ctx.clip();
    if (v.tongue > 0) {
      ctx.fillStyle = '#e2667a';
      ctx.beginPath();
      const ty = v.tongueUp ? bottom * 0.35 : bottom * 0.75;
      ctx.ellipse(0, ty + oh * 0.25, hw * 0.62, oh * 0.32 * v.tongue + 1, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (v.teeth > 0) {
      ctx.fillStyle = '#ffffff';
      const th = Math.max(2, oh * 0.28 * v.teeth);
      ctx.fillRect(-hw, top * 1.2 - 2, hw * 2, th - top * 0.25 + 2);
      if (v.lipIn) ctx.fillRect(-hw, top + th * 0.4, hw * 2, th * 0.5);
    }
    ctx.restore();
  } else if (mouth.style === 'flat' && v.teeth > 0.5) {
    ctx.save();
    ctx.beginPath();
    lipsPath(ctx, hw, top, bottom, v.round);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-hw, top * 1.2 - 2, hw * 2, oh * 0.22 - top * 0.25 + 2);
    ctx.restore();
  }

  ctx.beginPath();
  lipsPath(ctx, hw, top, bottom, v.round);
  ctx.strokeStyle = mouth.line;
  ctx.lineWidth = lw;
  ctx.stroke();

  if (v.lipIn && mouth.style === 'cartoon') {
    ctx.beginPath();
    ctx.moveTo(-hw * 0.6, bottom * 0.55);
    ctx.quadraticCurveTo(0, bottom * 0.2, hw * 0.6, bottom * 0.55);
    ctx.lineWidth = lw * 0.8;
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------- side view ----------------
// Drawn facing right (+x); mirrored for mouths that face left. The front of the lips is at x = 0,
// the mouth line at y = 0. The cavity is a wedge from the corner (back in the face) to the front,
// where the lips part; the lips round out a little past the face's edge.
function drawSideMouth(ctx, m, v, level) {
  const w = m.w, h = m.h;
  ctx.save();
  ctx.translate(m.x, m.y);
  if (m.rot) ctx.rotate((m.rot * Math.PI) / 180);
  ctx.scale(sideOf(m), 1);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const lw = Math.max(1.5, h * (m.style === 'line' ? 0.1 : 0.085));
  const open = v.open * (0.55 + 0.45 * Math.min(1, Math.max(0, level)));
  const round = v.round || 0;
  const O = h * open * 0.85; // how far the lips part at the front
  const D = w * (0.62 + 0.38 * v.wide); // the corner of the mouth, back in the face
  const P = w * 0.12 * round; // lips push forward for O and U
  const T = h * 0.2; // lip thickness
  const bulge = w * (v.pressed ? 0.05 : 0.08) + w * 0.1 * round; // lips round out past the edge
  const uy = -O * 0.28, ly = O * 0.72; // upper / lower lip at the front
  const cy = -h * 0.12 * (v.smile || 0); // the corner lifts a little at rest
  const lower = v.lipIn ? -w * 0.07 : 0; // F / V: the lower lip tucks under the teeth
  const inset = w * 0.14;
  const skin = m.patch || '#f4c79a';
  const lineW = v.pressed ? lw * 1.4 : lw;

  if (m.style === 'line') {
    if (open < 0.05) {
      ctx.strokeStyle = m.line;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(-D, cy);
      ctx.quadraticCurveTo(-D * 0.4, 0, lw * 0.5, 0);
      ctx.stroke();
    } else {
      ctx.fillStyle = m.line;
      ctx.beginPath();
      ctx.moveTo(-D, cy);
      ctx.quadraticCurveTo(-D * 0.35, uy * 0.95, P + lw * 0.5, uy);
      ctx.lineTo(P + lower + lw * 0.5, ly);
      ctx.quadraticCurveTo(-D * 0.35, ly * 0.9, -D, cy);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const cavity = () => {
    ctx.beginPath();
    ctx.moveTo(-D, cy);
    ctx.quadraticCurveTo(-D * 0.35, uy * 0.95, P, uy);
    ctx.lineTo(P + lw * 0.6, uy + (ly - uy) * 0.45); // covers the face's own outline between the lips
    ctx.lineTo(P + lower, ly);
    ctx.quadraticCurveTo(-D * 0.35, ly * 0.9, -D, cy);
    ctx.closePath();
  };
  if (open >= 0.05) {
    cavity();
    ctx.fillStyle = m.style === 'flat' ? '#120808' : m.inner;
    ctx.fill();
    ctx.save();
    cavity();
    ctx.clip();
    if (m.style === 'cartoon' && v.tongue > 0) {
      ctx.fillStyle = '#e2667a';
      ctx.beginPath();
      if (v.tongueUp) ctx.ellipse(-D * 0.2, uy + (ly - uy) * 0.55, D * 0.34, O * 0.24 + 1, -0.45, 0, Math.PI * 2);
      else ctx.ellipse(-D * 0.38, ly - O * 0.08, D * 0.42, O * 0.3 * v.tongue + 1, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (v.teeth > (m.style === 'flat' ? 0.5 : 0)) {
      ctx.fillStyle = '#ffffff';
      const th = Math.max(2, O * 0.32 * Math.max(0.5, v.teeth));
      ctx.fillRect(-D * 0.6, uy - 2, D * 0.6 + P + lw * 2, th + 2);
    }
    ctx.restore();
  }

  // lips: skin over the face's edge, outlined on the outside only
  const upper = () => {
    ctx.moveTo(0, uy - T * 1.7);
    ctx.bezierCurveTo(P * 0.5 + bulge * 0.6, uy - T * 1.6, P + bulge, uy - T * 0.8, P + bulge * 0.55, uy - lw * 0.2);
    ctx.quadraticCurveTo(P + bulge * 0.2, uy + lw * 0.15, P - w * 0.03, uy);
  };
  const lowerLip = () => {
    ctx.moveTo(0, ly + T * 1.9);
    ctx.bezierCurveTo(P * 0.5 + bulge * 0.6 + lower, ly + T * 1.8, P + lower + bulge, ly + T * 0.8, P + lower + bulge * 0.55, ly + lw * 0.2);
    ctx.quadraticCurveTo(P + lower + bulge * 0.2, ly - lw * 0.15, P + lower - w * 0.03, ly);
  };
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.moveTo(-inset, uy - T * 1.7);
  upper();
  ctx.lineTo(-inset, uy);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-inset, ly + T * 1.9);
  lowerLip();
  ctx.lineTo(-inset, ly);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = m.line;
  ctx.lineWidth = lw;
  ctx.beginPath();
  upper();
  ctx.stroke();
  ctx.beginPath();
  lowerLip();
  ctx.stroke();

  // the mouth line / the edges of the opening
  ctx.lineWidth = lineW;
  ctx.beginPath();
  if (open < 0.05) {
    ctx.moveTo(-D, cy);
    ctx.quadraticCurveTo(-D * 0.4, 0, P + bulge * 0.3, 0);
  } else {
    ctx.moveTo(P, uy);
    ctx.quadraticCurveTo(-D * 0.35, uy * 0.95, -D, cy);
    ctx.quadraticCurveTo(-D * 0.35, ly * 0.9, P + lower, ly);
  }
  ctx.stroke();
  // a little crease at the corner
  if (m.style === 'cartoon') {
    ctx.lineWidth = lw * 0.7;
    ctx.beginPath();
    ctx.moveTo(-D - w * 0.02, cy - h * 0.04);
    ctx.quadraticCurveTo(-D - w * 0.1, cy + h * 0.02, -D - w * 0.06, cy + h * 0.12);
    ctx.stroke();
  }
  ctx.restore();
}

// Which viseme should a layer's mouth show at `frame`? Looks through the project's audio clips.
export function mouthStateAt(project, layerId, frame) {
  const fi = Math.floor(frame);
  for (const clip of project.audio) {
    if (clip.speaker !== layerId || !clip.vis || clip.muted) continue;
    const i = fi - clip.start;
    if (i >= 0 && i < clip.vis.length) {
      const code = clip.vis[i];
      const lv = clip.lv ? (clip.lv.charCodeAt(i) - 48) / 9 : 1;
      return { code, level: lv };
    }
  }
  return { code: 'X', level: 0 };
}
