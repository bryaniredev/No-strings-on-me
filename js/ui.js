// Small DOM helpers: element builder, modal dialogs, toasts, popover menus and form controls.
import { icon } from './icons.js';

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    if (typeof c === 'string' && c.startsWith('<svg')) {
      const span = document.createElement('span');
      span.className = 'ic-wrap';
      span.innerHTML = c;
      el.append(span);
    } else el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const iconBtn = (name, title, onClick, cls = '') =>
  h('button', { class: `icon-btn ${cls}`, title, 'aria-label': title, html: icon(name), onclick: onClick });

// ---------------- modal ----------------
export function modal({ title, body, buttons = [], wide = false, onClose, dismissable = true, cls = '' }) {
  const root = document.getElementById('modal-root');
  const back = h('div', { class: 'modal-back' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    onClose && onClose();
  };
  const foot = buttons.length
    ? h('div', { class: 'modal-foot' },
      buttons.map((b) =>
        h('button', {
          class: `btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`,
          disabled: b.disabled,
          onclick: async (e) => {
            const r = b.onClick ? await b.onClick(e) : undefined;
            if (r !== false) close();
          },
        }, b.label)))
    : null;
  const box = h('div', { class: `modal ${wide ? 'wide' : ''} ${cls}` },
    h('div', { class: 'modal-head' },
      h('h2', null, title),
      dismissable ? iconBtn('x', 'Close', close, 'modal-x') : null),
    h('div', { class: 'modal-body' }, body),
    foot);
  back.append(box);
  root.append(back);
  if (dismissable) back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  return { close, el: box };
}

export function confirmDialog(title, message, okLabel = 'OK', danger = false) {
  return new Promise((res) => {
    let answered = false;
    modal({
      title,
      body: h('p', null, message),
      onClose: () => { if (!answered) res(false); },
      buttons: [
        { label: 'Cancel', onClick: () => { answered = true; res(false); } },
        { label: okLabel, primary: !danger, danger, onClick: () => { answered = true; res(true); } },
      ],
    });
  });
}

export function promptDialog(title, value = '', placeholder = '') {
  return new Promise((res) => {
    let answered = false;
    const input = h('input', { type: 'text', class: 'text-input', value, placeholder });
    const m = modal({
      title,
      body: input,
      onClose: () => { if (!answered) res(null); },
      buttons: [
        { label: 'Cancel', onClick: () => { answered = true; res(null); } },
        { label: 'OK', primary: true, onClick: () => { answered = true; res(input.value.trim()); } },
      ],
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { answered = true; res(input.value.trim()); m.close(); }
    });
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}

// ---------------- toast ----------------
let toastTimer = null;
export function toast(msg, ms = 2400) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------------- popover menu ----------------
let openMenu = null;
export function closeMenu() {
  if (openMenu) { openMenu.remove(); openMenu = null; }
}
export function popMenu(anchor, items, { align = 'left' } = {}) {
  closeMenu();
  const back = h('div', { class: 'menu-back' });
  const menu = h('div', { class: 'menu' },
    items.map((it) => {
      if (it === '-') return h('div', { class: 'menu-sep' });
      if (it.header) return h('div', { class: 'menu-header' }, it.header);
      return h('button', {
        class: `menu-item ${it.danger ? 'danger' : ''} ${it.checked ? 'checked' : ''}`,
        disabled: it.disabled,
        onclick: () => { closeMenu(); it.onClick && it.onClick(); },
      }, it.icon ? h('span', { class: 'mi-icon', html: icon(it.icon, 18) }) : h('span', { class: 'mi-icon' }), h('span', null, it.label));
    }));
  back.append(menu);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) closeMenu(); });
  document.body.append(back);
  openMenu = back;
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let x = align === 'right' ? r.right - mw : r.left;
  let y = r.bottom + 6;
  if (y + mh > window.innerHeight - 8) y = Math.max(8, r.top - mh - 6);
  x = Math.max(8, Math.min(window.innerWidth - mw - 8, x));
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  return menu;
}

// ---------------- controls ----------------
export const SWATCHES = [
  '#1a1a1a', '#ffffff', '#f4c79a', '#e0a67a', '#a56a43', '#6b4226',
  '#e23b3b', '#f08a24', '#f6d23b', '#3fa34d', '#2bb3a6', '#2f6fd6',
  '#7a4fc9', '#f29bb6', '#8a8f98', '#3d4250',
];

export function colorControl(label, value, onChange) {
  const input = h('input', { type: 'color', class: 'color-input', value: toHex(value) });
  input.addEventListener('input', () => onChange(input.value));
  return h('label', { class: 'ctl ctl-color', title: label }, h('span', { class: 'ctl-label' }, label), input);
}

export function paletteControl(onPick, current) {
  return h('div', { class: 'palette' },
    SWATCHES.map((c) => h('button', {
      class: `swatch ${current && current.toLowerCase() === c ? 'on' : ''}`,
      style: { background: c },
      title: c,
      'aria-label': `Colour ${c}`,
      onclick: () => onPick(c),
    })));
}

export function sliderControl(label, value, min, max, step, onInput, fmt = (v) => v) {
  const out = h('span', { class: 'ctl-val' }, fmt(value));
  const input = h('input', { type: 'range', min, max, step, value });
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    out.textContent = fmt(v);
    onInput(v);
  });
  return h('label', { class: 'ctl ctl-slider' }, h('span', { class: 'ctl-label' }, label), input, out);
}

export function toggleControl(label, value, onChange, iconName) {
  const b = h('button', { class: `toggle ${value ? 'on' : ''}`, 'aria-pressed': value ? 'true' : 'false' },
    iconName ? h('span', { html: icon(iconName, 18) }) : null, label);
  b.addEventListener('click', () => {
    value = !value;
    b.classList.toggle('on', value);
    b.setAttribute('aria-pressed', value ? 'true' : 'false');
    onChange(value);
  });
  return b;
}

export function segControl(options, value, onChange, cls = '') {
  const wrap = h('div', { class: `seg small ${cls}` });
  for (const o of options) {
    const b = h('button', { class: o.value === value ? 'on' : '', title: o.title || o.label || '' },
      o.icon ? h('span', { html: icon(o.icon, 18) }) : null, o.label ? h('span', null, o.label) : null);
    b.addEventListener('click', () => {
      wrap.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onChange(o.value);
    });
    wrap.append(b);
  }
  return wrap;
}

export function selectControl(label, options, value, onChange) {
  const sel = h('select', { class: 'select' }, options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  sel.addEventListener('change', () => onChange(sel.value));
  return label ? h('label', { class: 'ctl' }, h('span', { class: 'ctl-label' }, label), sel) : sel;
}

export function numberControl(label, value, onChange, { step = 1, min, max, width } = {}) {
  const input = h('input', { type: 'number', class: 'num-input', value: round(value), step, min, max, inputmode: 'decimal' });
  if (width) input.style.width = width;
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    if (isFinite(v)) onChange(v);
  });
  return h('label', { class: 'ctl ctl-num' }, h('span', { class: 'ctl-label' }, label), input);
}

const round = (v) => Math.round(v * 100) / 100;

export function toHex(c) {
  if (!c) return '#000000';
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map((x) => x + x).join('');
  return '#000000';
}
