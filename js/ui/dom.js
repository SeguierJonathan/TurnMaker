// Petits utilitaires d'interface : création d'éléments, icônes, notifications, attente.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  upload: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M10.7 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3.2"/><path d="M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  slice: '<path d="M3 12h18"/><path d="M7 4h10v5H7zM7 15h10v5H7z"/>',
  split: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 4h4v16h-4z"/>',
  scatter: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M14 7h3a2 2 0 0 1 2 2v2M10 17H7a2 2 0 0 1-2-2v-2"/>',
  merge: '<path d="M8 6h8M8 18h8"/><path d="M12 6v12"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>',
  flame: '<path d="M12 22c4 0 7-2.7 7-6.8 0-3.4-2.2-5.6-3.6-7.2-.3 2-1.3 3.2-2.4 3.7C13.5 8 12 4.5 9 2c.3 3.4-1.4 5.4-3 7.4C4.9 10.8 5 12.6 5 15.2 5 19.3 8 22 12 22z"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  wing: '<path d="M3 15c5-6 11-7 18-6-6 2-11 4-18 6Z"/><path d="M3 15l2 3"/>',
  cursor: '<path d="m4 4 7 17 2.5-7.5L21 11z"/>',
  filePlus: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M12 12v6M9 15h6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  save: '<path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3"/><rect x="7" y="13" width="10" height="8" rx="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  ungroup: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 13h6"/>',
  tree: '<path d="M5 3v14a2 2 0 0 0 2 2h4"/><path d="M5 9h6"/><rect x="11" y="6" width="9" height="6" rx="1.5"/><rect x="11" y="16" width="9" height="6" rx="1.5"/>',
  mill: '<path d="M9 2h6v7l-1 2h-4L9 9z"/><path d="M11 11v8l1 3 1-3v-8"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
  box: '<path d="m12 2 9 5v10l-9 5-9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10"/>',
  vise: '<path d="M3 18h18M5 18v-6h5v6M14 18v-6h5v6M10 14h4M19 14h3"/>',
};

/**
 * Demande un texte (ex. nom de groupe). suggestions : propositions cliquables.
 * Retourne le texte saisi, ou null si annulé.
 */
export function promptDialog({ title, label, value = '', confirmLabel = 'OK', suggestions = [] }) {
  return new Promise((resolve) => {
    const root = h('div', { class: 'modal-backdrop' });
    const input = h('input', { type: 'text', value });
    const done = (v) => { root.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
    const ok = () => { const v = input.value.trim(); if (v) done(v); else input.focus(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
      if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); ok(); }
    };
    window.addEventListener('keydown', onKey, true);
    root.addEventListener('mousedown', (e) => { if (e.target === root) done(null); });
    const chips = suggestions.length
      ? h('div', { class: 'suggestions' }, ...suggestions.map((s) => h('button', { class: 'chip-btn', onclick: () => { input.value = s; ok(); } }, s)))
      : null;
    root.append(h('div', { class: 'modal small' },
      h('div', { class: 'modal-head' }, h('h2', {}, title)),
      h('div', { class: 'modal-text' }, h('label', { class: 'field' }, h('span', {}, label), input), chips),
      h('div', { class: 'modal-foot' },
        h('button', { class: 'btn ghost', onclick: () => done(null) }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: ok }, confirmLabel)),
    ));
    document.body.append(root);
    input.focus();
    input.select();
  });
}

/** Noms proposés pour les groupes d'un modèle d'avion. */
export const GROUP_SUGGESTIONS = ['Aile', 'Aile gauche', 'Aile droite', 'Fuselage', 'Dérive', 'Stabilisateur', 'Gouvernes', 'Nez', 'Verrière', 'Nacelles'];

/**
 * Petite fenêtre de choix. buttons : [{ label, value, kind:'primary'|'ghost'|'danger' }]
 * Retourne la valeur du bouton cliqué, ou null (Échap / clic à côté).
 */
export function choiceDialog({ title, message, buttons }) {
  return new Promise((resolve) => {
    const root = h('div', { class: 'modal-backdrop' });
    const done = (v) => { root.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    window.addEventListener('keydown', onKey, true);
    root.addEventListener('mousedown', (e) => { if (e.target === root) done(null); });
    const btns = buttons.map((b) => h('button', { class: 'btn ' + (b.kind || ''), onclick: () => done(b.value) }, b.label));
    root.append(h('div', { class: 'modal small' },
      h('div', { class: 'modal-head' }, h('h2', {}, title)),
      h('div', { class: 'modal-text' }, message),
      h('div', { class: 'modal-foot' }, ...btns),
    ));
    document.body.append(root);
    const primary = btns[buttons.findIndex((b) => b.kind === 'primary')];
    if (primary) primary.focus();
  });
}

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = 'ico ' + cls;
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name] || ''}</svg>`;
  return span;
}

export function toast(message, type = 'ok', ms = 4200) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: 'toast ' + type }, message);
  root.append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, ms);
}

/** Affiche le voile d'attente pendant une tâche (laisse le navigateur peindre avant de commencer). */
export async function busy(text, task) {
  const ov = document.getElementById('busy');
  document.getElementById('busy-text').textContent = text;
  ov.classList.remove('hidden');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  try { return await task(); } finally { ov.classList.add('hidden'); }
}

export function fmt(n, d = 1) {
  if (!isFinite(n)) return '–';
  return Number(n.toFixed(d)).toLocaleString('fr-FR', { maximumFractionDigits: d });
}

export function dimsText(b) {
  if (!b) return '';
  return `${fmt(b.size[0])} × ${fmt(b.size[1])} × ${fmt(b.size[2])} mm`;
}

/** Champ numérique avec unité. */
export function numberInput({ value, step = 1, min, max, unit = 'mm', onInput, id }) {
  const input = h('input', { type: 'number', value, step, min, max, id });
  if (onInput) input.addEventListener('input', () => { const v = parseFloat(input.value); if (isFinite(v)) onInput(v); });
  return { wrap: h('div', { class: 'unit-input' }, input, unit ? h('em', {}, unit) : null), input };
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'segmented' });
  const buttons = options.map(([v, label]) => {
    const b = h('button', { 'data-v': v, class: v === value ? 'on' : '' }, label);
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.classList.toggle('on', x === b));
      onChange(v);
    });
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}
