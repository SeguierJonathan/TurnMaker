// Fenêtre « Dessiner une pièce » : étages (Ø, longueur, chanfrein) depuis la face avant, et alésages.
import { h } from './dom.js';
import { shaftPolygon } from '../geometry/revolve.js';

const DEFAULT = {
  name: 'Axe',
  steps: [{ d: 20, len: 15, ch: 1 }, { d: 30, len: 20, ch: 0.5 }, { d: 36, len: 6, ch: 0.5 }],
  bores: [],
};

/** Retourne { name, steps, bores } ou null. */
export function profileDialog(init = null) {
  const data = structuredClone(init || DEFAULT);
  data.bores = data.bores || [];
  return new Promise((resolve) => {
    const root = h('div', { class: 'modal-backdrop' });
    const done = (v) => { root.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    window.addEventListener('keydown', onKey, true);
    const name = h('input', { type: 'text', value: data.name });
    const stepsEl = h('div', { class: 'pt-rows' }), boresEl = h('div', { class: 'pt-rows' });
    const preview = h('canvas', { class: 'profile-preview', width: 560, height: 200 });
    const numIn = (v, on, step = 0.5) => { const i = h('input', { type: 'number', value: v, step, min: 0 }); i.addEventListener('input', () => { const x = parseFloat(i.value); if (isFinite(x) && x >= 0) { on(x); draw(); } }); return i; };
    function renderRows() {
      stepsEl.innerHTML = '';
      stepsEl.append(h('div', { class: 'pd-row head' }, h('span', {}, '#'), h('span', {}, 'Ø'), h('span', {}, 'Longueur'), h('span', {}, 'Chanfrein'), h('span', {})));
      data.steps.forEach((s, i) => stepsEl.append(h('div', { class: 'pd-row' }, h('b', {}, String(i + 1)),
        numIn(s.d, (v) => { s.d = v; }), numIn(s.len, (v) => { s.len = v; }), numIn(s.ch || 0, (v) => { s.ch = v; }, 0.1),
        h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => { if (data.steps.length > 1) { data.steps.splice(i, 1); renderRows(); draw(); } } }, '×'))));
      boresEl.innerHTML = '';
      if (data.bores.length) boresEl.append(h('div', { class: 'pd-row head' }, h('span', {}, '#'), h('span', {}, 'Ø'), h('span', {}, 'Profondeur'), h('span', {}), h('span', {})));
      data.bores.forEach((b, i) => boresEl.append(h('div', { class: 'pd-row' }, h('b', {}, String(i + 1)),
        numIn(b.d, (v) => { b.d = v; }), numIn(b.len, (v) => { b.len = v; }), h('span', {}),
        h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => { data.bores.splice(i, 1); renderRows(); draw(); } }, '×'))));
    }
    function draw() {
      const c = preview.getContext('2d'), W = preview.width, H = preview.height;
      c.clearRect(0, 0, W, H);
      const ok = data.steps.every((s) => s.d > 0 && s.len > 0);
      if (!ok) return;
      const poly = shaftPolygon(data.steps, data.bores);
      let L = 0, R = 0;
      for (const [z, r] of poly) { L = Math.max(L, -z); R = Math.max(R, r); }
      const k = Math.min((W - 40) / L, (H - 20) / (2 * R));
      const X = (z) => W - 20 + z * k, Y = (r) => H / 2 - r * k;
      const style = getComputedStyle(document.documentElement);
      c.fillStyle = (style.getPropertyValue('--accent') || '#f26b0f').trim() + '33';
      c.strokeStyle = (style.getPropertyValue('--accent') || '#f26b0f').trim();
      c.lineWidth = 1.5;
      for (const sgn of [1, -1]) {
        c.beginPath();
        poly.forEach(([z, r], i) => (i ? c.lineTo(X(z), Y(sgn * r)) : c.moveTo(X(z), Y(sgn * r))));
        c.closePath(); c.fill(); c.stroke();
      }
      c.setLineDash([6, 4]); c.strokeStyle = '#8a919c'; c.beginPath(); c.moveTo(10, H / 2); c.lineTo(W - 10, H / 2); c.stroke(); c.setLineDash([]);
    }
    renderRows();
    root.append(h('div', { class: 'modal profile-modal' },
      h('div', { class: 'modal-head' }, h('h2', {}, 'Dessiner une pièce')),
      h('div', { class: 'modal-text' },
        h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
        preview,
        h('h3', {}, 'Étages, depuis la face avant (côté contre-pointe)'),
        stepsEl,
        h('button', { class: 'btn small', onclick: () => { const l = data.steps[data.steps.length - 1]; data.steps.push({ d: l ? l.d + 6 : 20, len: 10, ch: 0.5 }); renderRows(); draw(); } }, '+ Étage'),
        h('h3', {}, 'Alésages, depuis la face avant'),
        boresEl,
        h('button', { class: 'btn small', onclick: () => { data.bores.push({ d: 8, len: 10 }); renderRows(); draw(); } }, '+ Alésage'),
        h('p', { class: 'hint small' }, 'Diamètres et longueurs en mm. Chanfrein à 45° sur l’arête avant de l’étage.')),
      h('div', { class: 'modal-foot' },
        h('button', { class: 'btn ghost', onclick: () => done(null) }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: () => {
          const steps = data.steps.filter((s) => s.d > 0 && s.len > 0);
          if (!steps.length) return;
          done({ name: name.value.trim() || 'Pièce', steps, bores: data.bores.filter((b) => b.d > 0 && b.len > 0) });
        } }, init ? 'Modifier' : 'Créer')),
    ));
    document.body.append(root);
    draw();
  });
}
