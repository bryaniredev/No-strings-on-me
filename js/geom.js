// 2D affine matrices are arrays [a, b, c, d, e, f] (same layout as canvas setTransform):
//   x' = a*x + c*y + e
//   y' = b*x + d*y + f
export const DEG = Math.PI / 180;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const ident = () => [1, 0, 0, 1, 0, 0];

export function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function inv(m) {
  const d = m[0] * m[3] - m[1] * m[2];
  if (!d || !isFinite(d)) return ident();
  const id = 1 / d;
  return [
    m[3] * id,
    -m[1] * id,
    -m[2] * id,
    m[0] * id,
    (m[2] * m[5] - m[3] * m[4]) * id,
    (m[1] * m[4] - m[0] * m[5]) * id,
  ];
}

export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const applyVec = (m, x, y) => [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
export const det = (m) => m[0] * m[3] - m[1] * m[2];
export const matScale = (m) => Math.sqrt(Math.abs(det(m))) || 1;
export const matAngle = (m) => Math.atan2(m[1], m[0]) / DEG;
export const translateM = (x, y) => [1, 0, 0, 1, x, y];
export const scaleM = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];
export function rotateM(deg) {
  const r = deg * DEG, c = Math.cos(r), s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}
// Transform about a centre point: T(c) * M * T(-c)
export const aboutPoint = (m, cx, cy) => mul(translateM(cx, cy), mul(m, translateM(-cx, -cy)));

// Matrix for a pose {x, y, rot, sx, sy} rotating/scaling about pivot (px, py):
//   T(p + t) * R(rot) * S(sx, sy) * T(-p)
export function poseMatrix(px, py, pose) {
  const r = pose.rot * DEG, c = Math.cos(r), s = Math.sin(r);
  const a = c * pose.sx, b = s * pose.sx, cc = -s * pose.sy, d = c * pose.sy;
  const tx = px + pose.x, ty = py + pose.y;
  return [a, b, cc, d, tx - a * px - cc * py, ty - b * px - d * py];
}

export const angleOf = (dx, dy) => Math.atan2(dy, dx) / DEG;
export function normAngle(d) {
  d = d % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}
export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

export function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx - px, y = ay + t * dy - py;
  return x * x + y * y;
}

// ---------- polygons (flat arrays [x0, y0, x1, y1, ...]) ----------
export function pointInPoly(x, y, p) {
  let inside = false;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], yi = p[i * 2 + 1], xj = p[j * 2], yj = p[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polyArea(p) {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
  }
  return a / 2;
}

export function polyCentroid(p) {
  const n = p.length / 2;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const f = p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
    a += f;
    cx += (p[i * 2] + p[j * 2]) * f;
    cy += (p[i * 2 + 1] + p[j * 2 + 1]) * f;
  }
  if (Math.abs(a) < 1e-6) {
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { sx += p[i * 2]; sy += p[i * 2 + 1]; }
    return [sx / n, sy / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

export function ptsBBox(p, stride = 2, pad = 0) {
  if (!p || p.length < 2) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += stride) {
    const x = p[i], y = p[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

export function bboxUnion(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function bboxIntersect(a, b) {
  if (!a || !b) return null;
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export function transformBBox(m, bb) {
  const c = [
    apply(m, bb.x, bb.y),
    apply(m, bb.x + bb.w, bb.y),
    apply(m, bb.x, bb.y + bb.h),
    apply(m, bb.x + bb.w, bb.y + bb.h),
  ];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of c) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function transformPts(m, p, stride = 2) {
  const out = p.slice();
  for (let i = 0; i < p.length; i += stride) {
    const x = p[i], y = p[i + 1];
    out[i] = m[0] * x + m[2] * y + m[4];
    out[i + 1] = m[1] * x + m[3] * y + m[5];
  }
  return out;
}

// Ramer–Douglas–Peucker on flat point arrays with a stride (extra values per point are carried along).
export function simplifyPts(p, tol, stride = 2) {
  const n = p.length / stride;
  if (n <= 2) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = p[a * stride], ay = p[a * stride + 1], bx = p[b * stride], by = p[b * stride + 1];
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(p[i * stride], p[i * stride + 1], ax, ay, bx, by);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx > 0 && maxD > tol2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) for (let k = 0; k < stride; k++) out.push(p[i * stride + k]);
  return out;
}

// Grow (d > 0) or shrink (d < 0) a simple polygon by moving vertices along their normals.
export function offsetPoly(p, d) {
  const n = p.length / 2;
  if (n < 3 || !d) return p.slice();
  const s = polyArea(p) > 0 ? 1 : -1;
  const out = new Array(p.length);
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n, inx = (i + 1) % n;
    const x = p[i * 2], y = p[i * 2 + 1];
    let e1x = x - p[ip * 2], e1y = y - p[ip * 2 + 1];
    let e2x = p[inx * 2] - x, e2y = p[inx * 2 + 1] - y;
    const l1 = Math.hypot(e1x, e1y) || 1, l2 = Math.hypot(e2x, e2y) || 1;
    // outward normals (dy, -dx) for positive-area polygons
    const n1x = (s * e1y) / l1, n1y = (-s * e1x) / l1;
    const n2x = (s * e2y) / l2, n2y = (-s * e2x) / l2;
    let nx = n1x + n2x, ny = n1y + n2y;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const dot = Math.max(0.5, nx * n2x + ny * n2y);
    out[i * 2] = x + (nx * d) / dot;
    out[i * 2 + 1] = y + (ny * d) / dot;
  }
  return out;
}

export function ellipsePts(cx, cy, rx, ry, n = 40) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
  }
  return out;
}

export function rectPts(x, y, w, h) {
  return [x, y, x + w, y, x + w, y + h, x, y + h];
}

export function roundRectPts(x, y, w, h, r, seg = 5) {
  r = Math.min(r, w / 2, h / 2);
  const out = [];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= seg; i++) {
      const a = (a0 + (i / seg) * 90) * DEG;
      out.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  };
  corner(x + w - r, y + r, -90);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, 90);
  corner(x + r, y + r, 180);
  return out;
}
