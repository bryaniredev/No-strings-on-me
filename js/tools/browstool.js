// Brows tool (Rig mode): tap the character's own eyebrow strokes to make them movable, or tap the
// face where a brow should go to add a ready-made one. "Add eyebrows" puts a pair above the eyes.
// Brows never move by themselves: in Animate mode one control raises, lowers and furrows both at once.
import { app, emit, activeLayer, activePart, selectPart, changed } from '../app.js';
import { ed, worldsFor, requestRender, toScreen } from '../editor.js';
import { checkpoint } from '../history.js';
import { hitTest } from '../render.js';
import { partBBox, touchPart } from '../model.js';
import { apply, inv, matScale, clamp, pointInPoly, segDist2, bboxIntersect, DEG } from '../geom.js';
import { createBrows, makeBrow, browFromItems, refreshDrawnBrow, browLike, itemBox, moveBrow, browEnds, onBrow } from '../brows.js';
import { toast } from '../ui.js';

function newBrows(part) {
  const b = createBrows();
  if (part.eyes && part.eyes.lash) b.color = part.eyes.lash;
  return b;
}

// A pair of ready-made brows above the eyes. Returns how many were added.
export function autoBrows(part) {
  if (!part.eyes || !part.eyes.list.length) return 0;
  if (!part.brows) part.brows = newBrows(part);
  let n = 0;
  for (const e of part.eyes.list) {
    // skip an eye that already has a brow over it
    if (part.brows.list.some((b) => Math.abs(b.cx - e.cx) < e.rx && b.cy < e.cy)) continue;
    part.brows.list.push(makeBrow(e.cx, e.cy - e.ry - Math.max(4, e.ry * 0.42), e.rx * 1.9, 0));
    n++;
  }
  return n;
}

// Put a drawn brow's strokes back into the artwork.
function release(part, b) {
  if (b.kind === 'drawn' && b.items.length) {
    part.items.push(...b.items);
    touchPart(part);
  }
}

export function removeBrows(part) {
  if (!part.brows) return;
  for (const b of part.brows.list) release(part, b);
  part.brows = null;
}

// Is rest point (x, y) on item `it`? slack in rest units.
function nearItem(it, x, y, slack) {
  const bb = itemBox(it);
  if (!bb || x < bb.x - slack || y < bb.y - slack || x > bb.x + bb.w + slack || y > bb.y + bb.h + slack) return false;
  if (it.type === 'path' && it.bez) return true; // curves: their box is close enough
  const stride = it.type === 'stroke' ? 3 : 2;
  const p = it.pts, n = p.length / stride;
  if (it.type === 'path' && it.closed && it.fill) {
    const flat = [];
    for (let i = 0; i < n; i++) flat.push(p[i * stride], p[i * stride + 1]);
    if (pointInPoly(x, y, flat)) return true;
  }
  const r = (it.type === 'stroke' ? (it.w || 1) / 2 : (it.sw || 1) / 2) + slack;
  if (n === 1) return Math.hypot(p[0] - x, p[1] - y) <= r;
  for (let i = 1; i < n; i++) {
    if (segDist2(x, y, p[(i - 1) * stride], p[(i - 1) * stride + 1], p[i * stride], p[i * stride + 1]) <= r * r) return true;
  }
  if (it.type === 'path' && it.closed && n > 2) {
    return segDist2(x, y, p[(n - 1) * stride], p[(n - 1) * stride + 1], p[0], p[1]) <= r * r;
  }
  return false;
}

// The topmost brow-shaped stroke of the part under (x, y), or -1.
function browItemAt(part, x, y, slack) {
  const pbb = partBBox(part);
  const eyes = part.eyes ? part.eyes.list : [];
  for (let i = part.items.length - 1; i >= 0; i--) {
    const it = part.items[i];
    if (!browLike(it, pbb) || !nearItem(it, x, y, slack)) continue;
    const bb = itemBox(it);
    // part of an eye (lashes, the eye's own outline), not a brow
    if (eyes.some((e) => e.cx > bb.x && e.cx < bb.x + bb.w && e.cy > bb.y && e.cy < bb.y + bb.h)) continue;
    return i;
  }
  return -1;
}

export const browsTool = {
  id: 'brows', name: 'Eyebrows', icon: 'brows', key: 'b', fingerAlways: true,
  sel: null, // { partId, idx }
  drag: null,

  selected() {
    const layer = activeLayer();
    if (!this.sel || !layer) return null;
    const part = layer.parts.find((q) => q.id === this.sel.partId);
    if (!part || !part.brows || !part.brows.list[this.sel.idx]) return null;
    return { layer, part, brow: part.brows.list[this.sel.idx] };
  },

  removeSelected() {
    const s = this.selected();
    if (!s) return;
    checkpoint();
    release(s.part, s.brow);
    s.part.brows.list.splice(this.sel.idx, 1);
    if (!s.part.brows.list.length) s.part.brows = null;
    this.sel = null;
    this.done();
  },

  addAboveEyes(part) {
    if (!part || !part.eyes || !part.eyes.list.length) {
      toast('Give the character eyes first (Eyes tool), or tap where each eyebrow should go.', 4000);
      return;
    }
    checkpoint();
    const n = autoBrows(part);
    this.sel = null;
    this.done();
    toast(n ? 'Eyebrows added. Drag them into place, or drag an end to tilt and resize.' : 'These eyes already have eyebrows.', 4000);
  },

  done() {
    changed('brows');
    emit('parts');
    emit('brows');
    requestRender();
  },

  down(p) {
    const layer = activeLayer();
    if (!layer) { toast('Add a character first.'); return; }
    if (layer.locked) { toast(`"${layer.name}" is locked.`); return; }
    const worlds = worldsFor(layer);
    const slackPx = p.type === 'touch' ? 12 : 6;
    // an existing brow: select it, drag to move, drag an end of a ready-made one to tilt/resize
    const order = [activePart(), ...[...layer.parts].reverse()].filter((q, i, a) => q && a.indexOf(q) === i);
    for (const part of order) {
      if (!part.brows) continue;
      const w = worlds.get(part.id);
      if (!w) continue;
      const [rx, ry] = apply(inv(w), p.x, p.y);
      const slack = slackPx / (ed.view.zoom * matScale(w));
      let idx = -1, end = -1;
      part.brows.list.forEach((b, i) => {
        if (idx >= 0) return;
        if (b.kind === 'made') {
          const ends = browEnds(b);
          for (let k = 0; k < 2; k++) if (Math.hypot(ends[k][0] - rx, ends[k][1] - ry) <= slack * 1.4) { idx = i; end = k; return; }
        }
        if (onBrow(part.brows, b, rx, ry, slack)) idx = i;
      });
      if (idx < 0) continue;
      if (app.activePartId !== part.id) selectPart(layer.id, part.id);
      this.sel = { partId: part.id, idx };
      checkpoint();
      const b = part.brows.list[idx];
      this.drag = { part, w, b, mode: end >= 0 ? 'end' : 'move', end, last: [rx, ry], moved: false };
      emit('brows');
      requestRender();
      return;
    }
    // a new brow on the part under the finger
    const tol = (p.type === 'touch' ? 14 : 6) / ed.view.zoom;
    const hit = hitTest(app.project, p.x, p.y, { worlds: ed.worlds, layerId: layer.id, skipLocked: true, tol, q: ed.q, rest: true });
    if (!hit) { toast('Tap an eyebrow, or the face where one should go.'); return; }
    const part = hit.part;
    if (app.activePartId !== part.id) selectPart(layer.id, part.id);
    const w = worlds.get(part.id);
    const [rx, ry] = apply(inv(w), p.x, p.y);
    const slack = slackPx / (ed.view.zoom * matScale(w));
    checkpoint();
    if (!part.brows) part.brows = newBrows(part);
    const list = part.brows.list;
    const ii = browItemAt(part, rx, ry, slack);
    let idx;
    if (ii >= 0) {
      // the character's own stroke: lift it out of the artwork so it can move
      const [it] = part.items.splice(ii, 1);
      touchPart(part);
      const bb = itemBox(it);
      const grow = { x: bb.x - slack, y: bb.y - slack, w: bb.w + slack * 2, h: bb.h + slack * 2 };
      idx = list.findIndex((b) => b.kind === 'drawn' && bboxIntersect(grow, { x: b.cx - b.len / 2, y: b.cy - b.h / 2, w: b.len, h: b.h }));
      if (idx >= 0) refreshDrawnBrow(Object.assign(list[idx], { items: [...list[idx].items, it] }));
      else { list.push(browFromItems([it])); idx = list.length - 1; }
      toast(list.length === 1 ? 'Eyebrow ready! Now tap the other one.' : 'Eyebrows ready. In Animate mode, use the brows control above the head to raise or furrow them.', 4500);
    } else {
      let len;
      const eyes = part.eyes ? part.eyes.list : [];
      if (eyes.length) {
        let best = eyes[0];
        for (const e of eyes) if (Math.hypot(e.cx - rx, e.cy - ry) < Math.hypot(best.cx - rx, best.cy - ry)) best = e;
        len = best.rx * 1.9;
      } else {
        const bb = partBBox(part);
        len = clamp(bb ? bb.w * 0.22 : 40, 8, 300);
      }
      list.push(makeBrow(rx, ry, len, 0));
      idx = list.length - 1;
      this.drag = { part, w, b: list[idx], mode: 'move', end: -1, last: [rx, ry], moved: false };
      toast('Eyebrow added. Drag it into place, drag an end to tilt or resize.', 4000);
    }
    this.sel = { partId: part.id, idx };
    this.done();
  },

  move(p) {
    const d = this.drag;
    if (!d) return;
    const [rx, ry] = apply(inv(d.w), p.x, p.y);
    const b = d.b;
    if (d.mode === 'move') {
      moveBrow(b, rx - d.last[0], ry - d.last[1]);
      d.last = [rx, ry];
    } else {
      const other = browEnds(b)[1 - d.end];
      const dx = rx - other[0], dy = ry - other[1];
      const len = Math.hypot(dx, dy);
      if (len >= 4) {
        let a = Math.atan2(dy, dx) / DEG;
        if (a > 90) a -= 180;
        if (a < -90) a += 180;
        b.len = len;
        b.ang = clamp(a, -60, 60);
        b.cx = (rx + other[0]) / 2;
        b.cy = (ry + other[1]) / 2;
      }
    }
    d.moved = true;
    requestRender();
  },

  up() {
    if (!this.drag) return;
    this.drag = null;
    this.done();
  },

  cancel() { this.drag = null; },

  overlay(ctx) {
    const layer = activeLayer();
    if (!layer || !layer.visible) return;
    const worlds = ed.worlds.get(layer.id);
    if (!worlds) return;
    const dpr = ed.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const part of layer.parts) {
      if (!part.brows || !worlds.get(part.id)) continue;
      const w = worlds.get(part.id);
      const weight = part.brows.weight || 0.16;
      part.brows.list.forEach((b, i) => {
        const sel = this.sel && this.sel.partId === part.id && this.sel.idx === i;
        const hh = (b.kind === 'made' ? b.len * weight / 2 + b.arch * b.len : b.h / 2) + 3;
        const hl = b.len / 2 + 3;
        const c = Math.cos(b.ang * DEG), s = Math.sin(b.ang * DEG);
        ctx.beginPath();
        [[-hl, -hh], [hl, -hh], [hl, hh], [-hl, hh]].forEach(([lx, ly], k) => {
          const [x, y] = toScreen(...apply(w, b.cx + lx * c - ly * s, b.cy + lx * s + ly * c));
          if (k) ctx.lineTo(x * dpr, y * dpr); else ctx.moveTo(x * dpr, y * dpr);
        });
        ctx.closePath();
        ctx.setLineDash(sel ? [] : [5 * dpr, 4 * dpr]);
        ctx.strokeStyle = sel ? '#ff8a3d' : '#b18cff';
        ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr;
        ctx.stroke();
        ctx.setLineDash([]);
        if (sel && b.kind === 'made') {
          for (const [ex, ey] of browEnds(b)) {
            const [x, y] = toScreen(...apply(w, ex, ey));
            ctx.beginPath();
            ctx.arc(x * dpr, y * dpr, 6 * dpr, 0, Math.PI * 2);
            ctx.fillStyle = '#fff';
            ctx.fill();
            ctx.strokeStyle = '#ff8a3d';
            ctx.lineWidth = 2 * dpr;
            ctx.stroke();
          }
        }
      });
    }
  },
};
