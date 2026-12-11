// Page « Préparation » : pièce (importée ou dessinée par étages), axe de révolution, brut, serrage, zéro pièce.
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { project, makeBody } from '../core/project.js';
import { computeSetup, BAR_SIZES } from '../cam/setup.js';
import { machines } from '../machine/machineStore.js';
import { createLatheView } from './latheView.js';
import { meshObject, stockObject, profileObject, originObject } from '../viewer/camScene.js';
import { shaftMesh } from '../geometry/revolve.js';
import { profileDialog } from './profileDialog.js';

export function createPrepPage({ listEl, countEl, sideEl, viewEl, statusEl, emptyEl, drawBtn }) {
  const lv = createLatheView(viewEl);
  const viewer = lv.viewer;
  const show = { machine: true, stock: true };
  let selfEdit = false, fitted = false, sceneSig = null;

  const setup = () => computeSetup(project, machines.current);

  // ---------------------------------------------------------------- liste des corps
  function renderList() {
    listEl.innerHTML = '';
    countEl.textContent = String(project.bodies.length);
    for (const b of project.bodies) {
      const vis = h('button', { class: 'icon-btn', title: b.visible ? 'Masquer' : 'Afficher', onclick: () => project.updateBody(b.id, { visible: !b.visible }, b.visible ? 'Masquer' : 'Afficher') }, icon(b.visible ? 'eye' : 'eyeOff'));
      const edit = b.gen ? h('button', { class: 'icon-btn', title: 'Modifier le profil', onclick: () => drawPart(b) }, icon('sliders')) : null;
      const del = h('button', { class: 'icon-btn', title: 'Supprimer', onclick: () => project.removeBody(b.id) }, icon('trash'));
      listEl.append(h('li', { class: 'piece' + (b.visible ? '' : ' hidden-piece') },
        h('span', { class: 'swatch', style: { background: b.color } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name', title: b.name }, b.name), h('div', { class: 'p-sub' }, b.gen ? 'pièce dessinée' : `${fmt(b.mesh.indices.length / 3, 0)} triangles`)),
        edit, vis, del));
    }
    if (!project.bodies.length) listEl.append(h('li', { class: 'list-empty' }, 'Aucune pièce.'));
  }

  /** Pièce dessinée par étages (nouvelle ou modification). */
  async function drawPart(body = null) {
    const r = await profileDialog(body ? { name: body.name, ...body.gen } : null);
    if (!r) return;
    const mesh = shaftMesh(r.steps, r.bores);
    if (body) project.updateBody(body.id, { name: r.name, mesh, gen: { steps: r.steps, bores: r.bores } }, 'Modifier le profil');
    else {
      const first = !project.bodies.length;
      const b = { ...makeBody({ name: r.name, mesh }), gen: { steps: r.steps, bores: r.bores } };
      project.commit('Dessiner une pièce', () => { project.bodies = [...project.bodies, b]; if (first) project.setup = { ...project.setup, axis: 'z', flip: false }; });
      if (first) project.name = r.name;
    }
  }
  if (drawBtn) { drawBtn.prepend(icon('plus')); drawBtn.addEventListener('click', () => drawPart()); }

  // ---------------------------------------------------------------- panneau de droite
  function renderSide() {
    sideEl.innerHTML = '';
    const S = project.setup;
    const st = setup();
    const upd = (label, fn, key, rerender = false) => {
      selfEdit = !rerender;
      project.updateSetup(fn, label, key);
      selfEdit = false;
    };
    const num = (label, get, setter, opts = {}) => {
      const n = numberInput({ value: get() == null ? '' : round(get()), step: opts.step || 1, min: opts.min, unit: opts.unit ?? 'mm', onInput: (v) => upd(opts.label || label, (s) => setter(s, v), opts.key || label) });
      if (opts.placeholder) n.input.placeholder = opts.placeholder;
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    if (!project.bodies.length) {
      sideEl.append(section('Mise en position', h('p', { class: 'hint' }, 'Importe la pièce (STEP, STL…) ou dessine-la par étages pour définir le brut et le serrage.')));
      return;
    }

    // Axe
    sideEl.append(section('Axe de la pièce',
      h('div', { class: 'field' }, h('span', {}, 'Axe de révolution dans le fichier'), segmented([['auto', 'Auto'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], S.axis || 'auto', (v) => upd('Axe de la pièce', (s) => { s.axis = v; }, null, true))),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn small', onclick: () => upd('Retourner la pièce', (s) => { s.flip = !s.flip; }, null, true) }, icon('rotate'), 'Retourner (avant ↔ arrière)')),
      h('p', { class: 'hint small' }, st.axis ? `Axe utilisé : ${st.axis.toUpperCase()}. La face avant (côté contre-pointe) est usinée en premier ; l’arrière est tronçonné.` : ''),
    ));

    // Brut
    const stk = S.stock;
    const stockBody = [
      h('div', { class: 'field' }, h('span', {}, 'Diamètre'), segmented([['auto', 'D’après la pièce'], ['manual', 'Saisi']], stk.mode, (v) => upd('Brut', (s) => {
        if (v === 'manual' && st.stock) s.stock.d = round(st.stock.d);
        s.stock.mode = v;
      }, null, true))),
    ];
    if (stk.mode === 'auto') {
      stockBody.push(h('div', { class: 'grid2' },
        num('Surépaisseur au rayon', () => stk.margin, (s, v) => { s.stock.margin = Math.max(0, v); }, { step: 0.5 }),
        h('label', { class: 'check', style: { alignSelf: 'end', marginBottom: '8px' } }, checkbox(stk.roundBar, (on) => upd('Barre du commerce', (s) => { s.stock.roundBar = on; })), 'Barre du commerce')));
    } else {
      const dl = h('datalist', { id: 'bar-sizes' }, ...BAR_SIZES.map((v) => h('option', { value: v })));
      const f = num('Ø du brut', () => stk.d, (s, v) => { s.stock.d = Math.max(1, v); });
      f.querySelector('input').setAttribute('list', 'bar-sizes');
      stockBody.push(h('div', { class: 'grid2' }, f, dl));
    }
    stockBody.push(h('div', { class: 'grid2' },
      num('Ø intérieur (tube)', () => stk.bore, (s, v) => { s.stock.bore = Math.max(0, v); }, { hint: '0 : barre pleine' }),
      num('Surépaisseur face avant', () => stk.face, (s, v) => { s.stock.face = Math.max(0, v); }, { step: 0.5, hint: 'Matière devant la pièce, enlevée par le dressage' })));
    stockBody.push(h('div', { class: 'p-sub', id: 'prep-stock-size' }));
    sideEl.append(section('Brut', ...stockBody));

    // Serrage
    sideEl.append(section('Serrage dans le mandrin',
      h('div', { class: 'grid2' },
        num('Longueur serrée', () => stk.grip, (s, v) => { s.stock.grip = Math.max(1, v); }, { hint: 'Longueur du brut prise dans les mors' }),
        num('Zone de tronçonnage', () => stk.gap, (s, v) => { s.stock.gap = Math.max(0, v); }, { step: 0.5, hint: 'Place laissée derrière la pièce pour la lame (largeur de lame + marge)' }),
        num('Sortie des mors', () => stk.stickout, (s, v) => { s.stock.stickout = v > 0 ? v : null; }, { placeholder: st.stock ? `${fmt(st.stock.stickout)} (auto)` : 'auto', hint: 'Longueur de brut qui dépasse des mors. Vide : pièce + surépaisseurs + garde' }),
        num('Garde devant les mors', () => stk.clearance, (s, v) => { s.stock.clearance = Math.max(0, v); }, { hint: 'Auto : distance entre la zone de tronçonnage et les mors' })),
      h('p', { class: 'hint small' }, 'Sortie des mors à 0 : calculée automatiquement.'),
    ));

    // Zéro pièce
    sideEl.append(section('Zéro pièce (G54)',
      h('div', { class: 'field' }, h('span', {}, 'Z0'), segmented([['part', 'Face avant de la pièce'], ['stock', 'Face avant du brut']], S.originZ || 'part', (v) => upd('Zéro Z', (s) => { s.originZ = v; }))),
      h('p', { class: 'hint small' }, 'X0 est toujours l’axe de broche. Sur la machine : effleure la face pour le zéro Z (en tenant compte de la surépaisseur si Z0 est sur la pièce), et le diamètre pour le zéro X (page Commande).'),
    ));

    sideEl.append(section('Précision du profil',
      segmented([['rapide', 'Rapide'], ['normal', 'Normale'], ['fin', 'Fine']], S.quality, (v) => upd('Précision', (s) => { s.quality = v; })),
      h('p', { class: 'hint small' }, 'Pas de lecture du profil : 0,1 / 0,04 / 0,02 mm (plus les cassures exactes du maillage).'),
    ));
    sideEl.append(h('section', { class: 'card', id: 'prep-checks' }));
    updateInfo();
  }

  function checkbox(on, onChange) {
    const cb = h('input', { type: 'checkbox', checked: on });
    cb.addEventListener('change', () => onChange(cb.checked));
    return cb;
  }

  // ---------------------------------------------------------------- vue 3D et infos
  async function syncScene() {
    const st = setup();
    emptyEl.classList.toggle('hidden', !!project.bodies.length);
    await lv.sync();
    lv.setShowMachine(show.machine);
    const s = st.model ? [st, show.stock] : null;
    if (sceneSig && s && sceneSig[0] === s[0] && sceneSig[1] === s[1]) return;
    sceneSig = s;
    lv.clearContent();
    if (!st.model) return;
    lv.setWork({ chuckZ: st.chuckZ, stockR: st.stock.r, grip: st.stock.grip });
    lv.setTool(null);
    lv.setPose({ x: st.stock.r + 15, z: st.stock.front + 70 });
    const color = (project.bodies.find((b) => b.visible) || {}).color || '#7aa2f7';
    lv.content.add(meshObject(st.model, color));
    lv.content.add(profileObject(st.profile));
    if (show.stock) lv.content.add(stockObject(st.stock));
    lv.content.add(originObject(st.originZ, Math.max(8, Math.min(25, st.stock.d * 0.4))));
    if (!fitted) { setView('piece'); fitted = true; }
  }

  function updateInfo() {
    const st = setup();
    const sz = document.getElementById('prep-stock-size');
    if (sz && st.stock) sz.textContent = `Barre Ø ${fmt(st.stock.d, 2)}${st.stock.bore ? ` × Ø ${fmt(st.stock.bore, 2)}` : ''} · longueur à couper ${fmt(st.stock.length, 1)} mm · pièce Ø ${fmt(2 * st.profile.rMax, 2)} × ${fmt(st.length, 2)}`;
    const chk = document.getElementById('prep-checks');
    if (chk) {
      chk.innerHTML = '';
      chk.append(h('h2', {}, 'Vérifications'));
      const list = st.checks.length ? st.checks : [{ level: 'ok', text: 'Mise en position correcte.' }];
      for (const c of list) chk.append(h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text));
    }
    statusEl.innerHTML = '';
    if (st.model) {
      statusEl.append(h('span', {}, 'Pièce ', h('b', {}, `Ø ${fmt(2 * st.profile.rMax, 2)} × ${fmt(st.length, 2)} mm`)),
        h('span', {}, `Brut Ø ${fmt(st.stock.d, 2)} × ${fmt(st.stock.length, 1)} mm`),
        h('span', {}, `sortie des mors ${fmt(st.stock.stickout, 1)} mm`),
        st.profile.hasBore ? h('span', {}, 'alésage') : null);
    }
  }

  function setView(name) {
    if (name === 'piece' || name === 'brut') { lv.setView('iso'); return; }
    lv.setView(name, show.machine && lv.model ? lv.model.bounds() : null);
  }
  function setShow(key, on) { show[key] = on; sceneSig = null; syncScene(); }

  project.addEventListener('change', (e) => {
    renderList();
    if (!selfEdit || (e.detail && (e.detail.undo || e.detail.redo || e.detail.load))) renderSide(); else updateInfo();
    if (e.detail && e.detail.load) fitted = false;
    if (viewEl.offsetParent) syncScene();
  });
  machines.addEventListener('change', () => { renderSide(); sceneSig = null; if (viewEl.offsetParent) syncScene(); });

  renderList();
  renderSide();
  syncScene();
  return { viewer, setView, setShow, fit: () => setView('piece'), refresh: () => { renderSide(); sceneSig = null; syncScene(); } };
}

const round = (v) => Math.round((v ?? 0) * 100) / 100;
