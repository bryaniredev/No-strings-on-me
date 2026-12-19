import * as draw from './draw.js';
import * as rig from './rig.js';
import { puppet } from './puppet.js';
import { curve } from './curve.js';
import { eyesTool } from './eyestool.js';
import { browsTool } from './browstool.js';

export const TOOLS = {
  draw: [draw.brush, draw.shape, curve, draw.eraser, draw.line, draw.rect, draw.ellipse, draw.picker, draw.transform],
  rig: [rig.select, rig.cut, rig.pivot, rig.mouth, eyesTool, browsTool],
  animate: [puppet],
};

export function getTool(mode, id) {
  const list = TOOLS[mode] || [];
  return list.find((t) => t.id === id) || list[0] || null;
}
