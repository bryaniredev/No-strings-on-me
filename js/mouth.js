// Procedural cartoon mouths. A mouth sits on a part: { x, y, w, h, rot, style, line, inner, patch, patchOn }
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

export function createMouth(x, y, w = 70) {
  return {
    x, y, w, h: w * 0.62, rot: 0,
    style: 'cartoon',
    line: '#1b1010',
    inner: '#4a0f14',
    patch: '#f4c79a',
    patchOn: false,
  };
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
export function drawMouth(ctx, mouth, code = 'X', level = 1) {
  const v = VISEME_INFO[code] || VISEME_INFO.X;
  const w = mouth.w, h = mouth.h;
  ctx.save();
  ctx.translate(mouth.x, mouth.y);
  if (mouth.rot) ctx.rotate((mouth.rot * Math.PI) / 180);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (mouth.patchOn && mouth.patch) {
    ctx.fillStyle = mouth.patch;
    ctx.beginPath();
    ctx.ellipse(0, h * 0.12, w * 0.6, h * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
  }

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
