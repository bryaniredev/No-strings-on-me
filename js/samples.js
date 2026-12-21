// Built-in, pre-rigged sample assets (all original, drawn from simple shapes) and a demo scene.
import { createLayer, createPart, createProject, autoOrigin } from './model.js';
import { ellipsePts, roundRectPts } from './geom.js';
import { createMouth } from './mouth.js';
import { createEyes, eyeFromPoly, setGazeKey } from './eyes.js';
import { createBrows, makeBrow, setBrowKey } from './brows.js';
import { setKey } from './anim.js';

const OUT = '#1a1a1a';
const shape = (pts, fill, sw = 3, smooth = true, stroke = OUT) => ({ type: 'path', pts, closed: true, smooth, fill, stroke: sw ? stroke : null, sw });
const oval = (cx, cy, rx, ry, fill, sw = 3) => shape(ellipsePts(cx, cy, rx, ry, 36), fill, sw);
const box = (x, y, w, h, r, fill, sw = 3) => shape(roundRectPts(x, y, w, h, r, 4), fill, sw, false);
const line = (pts, w = 3, color = OUT) => ({ type: 'path', pts, closed: false, smooth: true, fill: null, stroke: color, sw: w });

function part(name, parentId, pivot, items) {
  const p = createPart(name, parentId);
  p.pivot = { x: pivot[0], y: pivot[1] };
  p.pivotSet = true;
  p.items = items;
  return p;
}

// An original cut-out kid. cx = centre x, gy = ground y.
// hair: 'spiky' (short spiky hair) or 'puffs' (two curly puffs)
export function buildKid(project, {
  cx = 400, gy = 640, name = 'Kid', hair = 'spiky', hairColor = '#6b4226', shirt = '#2bb3a6', stripe = '#ffffff',
  pants = '#2f6fd6', shoes = '#ffffff', skin = '#f6d0a8',
} = {}) {
  const L = createLayer(project, name);
  const s = (x) => cx + x;
  const y = (v) => gy - 640 + v;
  const half = (v) => 60 + (16 * (v - 410)) / 150; // half-width of the shirt at height v
  const band = (y0, y1) => shape([s(-half(y0) + 1), y(y0), s(half(y0) - 1), y(y0), s(half(y1) - 1), y(y1), s(-half(y1) + 1), y(y1)], stripe, 0, false);
  const body = part('Body', null, [s(0), y(500)], [
    shape([s(-60), y(410), s(60), y(410), s(76), y(560), s(-76), y(560)], shirt, 3, false),
    band(452, 466),
    band(490, 504),
    shape([s(-60), y(410), s(60), y(410), s(76), y(560), s(-76), y(560)], null, 3, false),
    shape([s(-18), y(411), s(18), y(411), s(0), y(428)], skin, 2.5, false),
  ]);
  const shoe = (x0) => shape([s(x0 - 30), y(626), s(x0 - 26), y(608), s(x0 + 22), y(608), s(x0 + 34), y(620), s(x0 + 30), y(628)], shoes, 3, true);
  const legL = part('Leg L', null, [s(-25), y(558)], [box(s(-48), y(554), 42, 58, 4, pants), shoe(-30)]);
  const legR = part('Leg R', null, [s(25), y(558)], [box(s(6), y(554), 42, 58, 4, pants), shoe(30)]);
  const armL = part('Arm L', null, [s(-56), y(426)], [
    shape([s(-90), y(506), s(-64), y(512), s(-54), y(460), s(-74), y(452)], skin, 3, false),
    oval(s(-78), y(518), 15, 15, skin),
    shape([s(-58), y(412), s(-42), y(422), s(-52), y(468), s(-80), y(460)], shirt, 3, false),
  ]);
  const armR = part('Arm R', null, [s(56), y(426)], [
    shape([s(74), y(452), s(54), y(460), s(64), y(512), s(90), y(506)], skin, 3, false),
    oval(s(78), y(518), 15, 15, skin),
    shape([s(42), y(422), s(58), y(412), s(80), y(460), s(52), y(468)], shirt, 3, false),
  ]);
  const headItems = [];
  if (hair === 'puffs') headItems.push(oval(s(-90), y(300), 40, 40, hairColor), oval(s(90), y(300), 40, 40, hairColor));
  headItems.push(oval(s(0), y(330), 90, 84, skin));
  if (hair === 'puffs') {
    headItems.push(shape([...ellipseArc(s(0), y(318), 90, 78, 180, 360, 16), s(80), y(300), s(40), y(286), s(0), y(292), s(-40), y(286), s(-80), y(300)], hairColor, 3, true));
  } else {
    headItems.push(shape([
      s(-92), y(318), s(-84), y(266), s(-64), y(282), s(-52), y(236), s(-28), y(266), s(-6), y(226), s(16), y(262),
      s(42), y(232), s(54), y(276), s(80), y(256), s(92), y(318), s(74), y(300), s(40), y(290), s(0), y(294), s(-40), y(290), s(-74), y(300),
    ], hairColor, 3, false));
  }
  headItems.push(
    oval(s(-24), y(344), 24, 28, '#ffffff', 2.5),
    oval(s(24), y(344), 24, 28, '#ffffff', 2.5),
    oval(s(-17), y(348), 4.5, 4.5, OUT, 0),
    oval(s(17), y(348), 4.5, 4.5, OUT, 0),
  );
  const head = part('Head', null, [s(0), y(408)], headItems);
  for (const q of [legL, legR, armL, armR, head]) q.parentId = body.id;
  head.mouth = createMouth(s(0), y(384), 48);
  // living eyes: the white ovals and pupils drawn above, taken over so they blink and look around
  const eyes = createEyes();
  eyes.lid = skin;
  eyes.lash = OUT;
  for (const side of [-1, 1]) {
    eyes.list.push(eyeFromPoly(ellipsePts(s(24 * side), y(344), 22.75, 26.75, 36), {
      px: s(17 * side), py: y(348), pr: 4.5, pupil: OUT, white: '#ffffff', lw: 2.5,
    }));
  }
  head.eyes = eyes;
  // eyebrows: still unless animated (raise, lower, furrow)
  const brows = createBrows();
  brows.color = hairColor;
  brows.weight = 0.17;
  for (const side of [-1, 1]) {
    const b = makeBrow(s(24 * side), y(308), 40, 0);
    b.arch = 0.14;
    brows.list.push(b);
  }
  head.brows = brows;
  L.parts.push(legL, legR, body, armL, armR, head);
  autoOrigin(L);
  return L;
}

// The kid seen from the side, looking right. Its mouth is a side-view mouth on the edge of the
// face, so it lip-syncs in profile; one eye and one eyebrow.
export function buildKidSide(project, {
  cx = 400, gy = 640, name = 'Kid (side)', hairColor = '#6b4226', shirt = '#2bb3a6', stripe = '#ffffff',
  pants = '#2f6fd6', shoes = '#ffffff', skin = '#f6d0a8',
} = {}) {
  const L = createLayer(project, name);
  const s = (x) => cx + x;
  const y = (v) => gy - 640 + v;
  const P = (pts) => pts.map((v, i) => (i % 2 ? y(v) : s(v)));
  const shoe = (dx) => shape(P([-24 + dx, 628, -22 + dx, 608, 16 + dx, 606, 34 + dx, 616, 32 + dx, 628]), shoes, 3, true);
  const legB = part('Leg back', null, [s(-6), y(558)], [box(s(-20), y(554), 32, 58, 4, pants), shoe(-4)]);
  const legF = part('Leg front', null, [s(-2), y(558)], [box(s(-14), y(554), 32, 58, 4, pants), shoe(4)]);
  const torso = P([-34, 410, 30, 410, 40, 560, -42, 560]);
  const bandAt = (y0, y1) => shape(P([-34 - (y0 - 410) * 0.05 + 1, y0, 30 + (y0 - 410) * 0.067 - 1, y0, 30 + (y1 - 410) * 0.067 - 1, y1, -34 - (y1 - 410) * 0.05 + 1, y1]), stripe, 0, false);
  const body = part('Body', null, [s(0), y(500)], [
    shape(torso, shirt, 3, false), bandAt(452, 466), bandAt(490, 504), shape(torso, null, 3, false),
  ]);
  const arm = part('Arm', null, [s(-2), y(428)], [
    shape(P([-6, 470, 10, 470, 18, 510, -2, 514]), skin, 3, false),
    oval(s(8), y(518), 14, 14, skin),
    shape(P([-16, 418, 12, 418, 14, 476, -10, 478]), shirt, 3, false),
  ]);
  // profile head: round at the back, a fairly straight front from forehead to chin
  const headPts = P([0, 246, 44, 252, 70, 282, 80, 318, 80, 350, 78, 366, 77, 382, 76, 398, 68, 412, 46, 420,
    10, 420, -30, 408, -62, 384, -84, 350, -88, 312, -74, 274, -42, 252]);
  const head = part('Head', null, [s(0), y(410)], [
    shape(P([72, 336, 100, 362, 92, 372, 72, 372]), skin, 3, true), // nose (the head covers its back)
    shape(headPts, skin, 3, true),
    shape(P([68, 286, 58, 246, 36, 264, 22, 224, 2, 254, -18, 222, -34, 256, -58, 232, -62, 266, -92, 262, -80, 292,
      -98, 306, -86, 324, -94, 350, -74, 342, -66, 312, -42, 288, 0, 278, 40, 280]), hairColor, 3, false),
    oval(s(-24), y(340), 11, 15, skin, 2.5), // ear
    line(P([-27, 332, -20, 338, -26, 348]), 2),
    oval(s(48), y(330), 12, 18, '#ffffff', 2.5),
    oval(s(54), y(334), 4.5, 4.5, OUT, 0),
  ]);
  for (const q of [legB, legF, arm, head]) q.parentId = body.id;
  head.mouth = createMouth(s(77), y(388), 30, 'side', 1);
  head.mouth.patch = skin;
  const eyes = createEyes();
  eyes.lid = skin;
  eyes.lash = OUT;
  eyes.list.push(eyeFromPoly(ellipsePts(s(48), y(330), 10.75, 16.75, 36), {
    px: s(54), py: y(334), pr: 4.5, pupil: OUT, white: '#ffffff', lw: 2.5,
  }));
  head.eyes = eyes;
  const brows = createBrows();
  brows.color = hairColor;
  brows.weight = 0.2;
  const brow = makeBrow(s(50), y(303), 28, -4);
  brow.arch = 0.14;
  brows.list.push(brow);
  head.brows = brows;
  L.parts.push(legB, body, legF, arm, head);
  autoOrigin(L);
  return L;
}

function ellipseArc(cx, cy, rx, ry, a0, a1, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
  }
  return out;
}

function wheelItems(cx, cy, r) {
  return [
    oval(cx, cy, r, r, '#222428'),
    oval(cx, cy, r * 0.45, r * 0.45, '#b9bec9', 2.5),
    box(cx - r * 0.08, cy - r * 0.42, r * 0.16, r * 0.84, 2, '#6b7080', 0),
    box(cx - r * 0.42, cy - r * 0.08, r * 0.84, r * 0.16, 2, '#6b7080', 0),
    oval(cx, cy, r * 0.12, r * 0.12, '#1a1a1a', 0),
  ];
}

export function buildCar(project, { x = 700, gy = 640, name = 'Car', color = '#f08a24' } = {}) {
  const L = createLayer(project, name);
  const y = (v) => gy - 640 + v;
  const X = (v) => x - 700 + v;
  const bodyPart = part('Car body', null, [X(880), y(560)], [
    shape([X(790), y(526), X(818), y(456), X(946), y(456), X(992), y(526)], color, 3, false),
    shape([X(808), y(522), X(828), y(468), X(872), y(468), X(872), y(522)], '#bfe3ff', 2.5, false),
    shape([X(886), y(522), X(886), y(468), X(938), y(468), X(970), y(522)], '#bfe3ff', 2.5, false),
    box(X(700), y(516), 360, 82, 22, color),
    oval(X(1048), y(544), 10, 9, '#fff3a6', 2.5),
    box(X(694), y(578), 30, 14, 5, '#9aa0ad', 2.5),
    box(X(1034), y(578), 30, 14, 5, '#9aa0ad', 2.5),
    line([X(880), y(530), X(880), y(590)], 2.5),
    box(X(892), y(540), 22, 6, 3, '#1a1a1a', 0),
  ]);
  const w1 = part('Wheel 1', bodyPart.id, [X(780), y(596)], wheelItems(X(780), y(596), 36));
  const w2 = part('Wheel 2', bodyPart.id, [X(980), y(596)], wheelItems(X(980), y(596), 36));
  w1.spin = { mode: 'roll', speed: 1 };
  w2.spin = { mode: 'roll', speed: 1 };
  L.parts.push(bodyPart, w1, w2);
  autoOrigin(L);
  return L;
}

export function buildScenery(project) {
  const W = project.width, H = project.height;
  const L = createLayer(project, 'Background');
  const sky = part('Sky things', null, [W / 2, H / 3], [
    oval(W - 150, 110, 56, 56, '#ffd84a', 0),
    shape([150, 120, 190, 90, 240, 95, 270, 120, 250, 145, 170, 148], '#ffffff', 0),
    shape([560, 80, 600, 58, 650, 62, 690, 84, 660, 104, 580, 104], '#ffffff', 0),
  ]);
  const land = part('Ground', null, [W / 2, H - 80], [
    shape([-40, H - 150, W * 0.25, H - 250, W * 0.55, H - 170, W * 0.8, H - 260, W + 40, H - 170, W + 40, H + 40, -40, H + 40], '#7fbf5a', 0),
    box(-40, H - 92, W + 80, 140, 0, '#5aa04a', 0),
    box(-40, H - 70, W + 80, 30, 0, '#8a8f98', 0),
    box(W * 0.12, H - 226, 18, 90, 4, '#7a4b2a', 0),
    oval(W * 0.12 + 9, H - 250, 60, 52, '#3f8f3f', 0),
  ]);
  L.parts.push(sky, land);
  L.locked = true;
  autoOrigin(L);
  return L;
}

export const SAMPLES = [
  { id: 'kid', name: 'Kid (rigged, talks)', tip: 'Switch to Animate and drag the arms, legs or head.', build: (p) => ({ layer: buildKid(p) }) },
  { id: 'kid2', name: 'Kid with puffs', tip: 'Switch to Animate and drag the arms, legs or head.', build: (p) => ({ layer: buildKid(p, { name: 'Kid 2', hair: 'puffs', hairColor: '#2a1a12', shirt: '#f08a24', stripe: '#f6d23b', pants: '#7a4fc9', shoes: '#e23b3b', skin: '#a56a43' }) }) },
  { id: 'kidside', name: 'Kid side view (talks in profile)', tip: 'Add a voice and pick this kid as the speaker: the side-view mouth lip-syncs.', build: (p) => ({ layer: buildKidSide(p) }) },
  { id: 'car', name: 'Car (rolling wheels)', tip: 'In Animate, drag the car body: the wheels roll by themselves.', build: (p) => ({ layer: buildCar(p) }) },
  { id: 'scenery', name: 'Sunny background', tip: 'The background is locked so it does not get in the way.', build: (p) => ({ layer: buildScenery(p) }) },
];

export function buildDemoProject() {
  const p = createProject({ name: 'Demo: Hello car' });
  const bg = buildScenery(p);
  const kid = buildKid(p, { cx: 300 });
  const kid2 = buildKid(p, { cx: 1150, name: 'Kid 2', hair: 'puffs', hairColor: '#2a1a12', shirt: '#f08a24', stripe: '#f6d23b', pants: '#7a4fc9', shoes: '#e23b3b', skin: '#a56a43' });
  const car = buildCar(p, { x: 600 });
  p.layers.push(bg, kid2, car, kid);
  // car drives in, waits, drives off (wheels roll automatically)
  setKey(car, 0, { x: -1100, y: 0, rot: 0, sx: 1, sy: 1 }, 'o');
  setKey(car, 60, { x: 0, y: 0, rot: 0, sx: 1, sy: 1 }, 'h');
  setKey(car, 170, { x: 0, y: 0, rot: 0, sx: 1, sy: 1 }, 'i');
  setKey(car, 236, { x: 1000, y: 0, rot: 0, sx: 1, sy: 1 });
  // kid waves
  const armR = kid.parts.find((q) => q.name === 'Arm R');
  const head = kid.parts.find((q) => q.name === 'Head');
  const P = (rot) => ({ x: 0, y: 0, rot, sx: 1, sy: 1 });
  [[0, 0], [64, 0], [76, -150], [86, -118], [96, -150], [106, -118], [116, -150], [126, -118], [140, -150], [160, 0]]
    .forEach(([f, r]) => setKey(armR, f, P(r), 's'));
  [[0, 0], [64, 0], [80, -9], [140, -9], [160, 4], [200, 0]].forEach(([f, r]) => setKey(head, f, P(r), 's'));
  // both kids watch the car arrive, then follow it as it leaves (w: 0 = straight ahead)
  const head2 = kid2.parts.find((q) => q.name === 'Head');
  const look = (eyes, keys) => keys.forEach(([f, x, y, w]) => setGazeKey(eyes, f, { x, y, w }, 's'));
  look(head.eyes, [[0, 0, 0, 0], [20, 200, 560, 1], [58, 760, 560, 1], [172, 760, 560, 1], [210, 1500, 560, 1], [236, 1500, 560, 0]]);
  look(head2.eyes, [[0, 0, 0, 0], [30, 300, 560, 1], [60, 760, 560, 1], [176, 760, 560, 1], [212, 1500, 560, 1], [238, 1500, 560, 0]]);
  // surprised when the car arrives; Kid frowns as it leaves, Kid 2 looks worried
  const brow = (b, keys) => keys.forEach(([f, lift, furrow]) => setBrowKey(b, f, { lift, furrow }, 's'));
  brow(head.brows, [[0, 0, 0], [52, 0, 0], [62, 0.85, -0.15], [118, 0.7, -0.1], [134, 0.15, 0], [172, 0.15, 0], [184, -0.35, 0.8], [226, -0.35, 0.8], [239, 0, 0]]);
  brow(head2.brows, [[0, 0, 0], [56, 0, 0], [66, 0.6, 0], [150, 0.6, 0], [176, 0.3, -0.7], [230, 0.3, -0.7], [239, 0, 0]]);
  return p;
}
