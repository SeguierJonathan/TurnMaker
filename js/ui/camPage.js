// Page « Usinage » : opérations de tournage (ordre, outil, réglages) et trajets calculés.
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { project } from '../core/project.js';
import { computeSetup } from '../cam/setup.js';
import { OP_TYPES, opType, defaultOp, opValues, toolFilter, METRIC_THREADS } from '../cam/ops.js';
import { tools, toolLabel, toolTypeName, toolDims } from '../cam/tools.js';
import { current } from '../cam/current.js';
import { machines } from '../machine/machineStore.js';
import { machineSummary } from '../machine/machine.js';
import { meshObject, stockObject, profileObject, pathsObject, opColor } from '../viewer/camScene.js';
import { createLatheView } from './latheView.js';
import { disposeTree } from '../machine/machineModel.js';

export function formatDuration(s) {
  if (!isFinite(s)) return '–';
  s = Math.round(s);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh} h ${String(mm).padStart(2, '0')}` : mm ? `${mm} min ${String(ss).padStart(2, '0')}` : `${ss} s`;
}

/** Boutons d'ajout : type + réglages de départ. */
const ADDS = [
  ['face', 'Dressage', {}], ['rough', 'Chariotage ébauche', { side: 'ext' }], ['finish', 'Chariotage finition', { side: 'ext' }],
  ['drill', 'Perçage', {}], ['rough', 'Alésage ébauche', { side: 'int' }], ['finish', 'Alésage finition', { side: 'int' }],
  ['groove', 'Gorges', {}], ['thread', 'Filetage', { side: 'ext' }], ['part', 'Tronçonnage', {}],
];

export function createCamPage({ leftEl, sideEl, viewEl, statusEl, onTools, onSimulate, onMachine }) {
  const lv = createLatheView(viewEl);
  const viewer = lv.viewer;
  let paths = null, sceneSig = null;
  const show = { all: true, rapids: true, machine: false };
  let selfEdit = false, fitted = false;

  const op = () => project.op(project.selectedOp);
  const itemOf = (id) => (current.program ? current.program.items.find((it) => it.op.id === id) : null);
  const toolOf = (o) => tools.resolve(o.toolId, opType(o.type).tools, toolFilter(o));

  // ---------------------------------------------------------------- liste des opérations
  function renderLeft() {
    leftEl.innerHTML = '';
    const m = machines.current;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Machine'),
      m ? h('div', {}, h('div', { class: 'p-name' }, m.name), h('div', { class: 'p-sub' }, machineSummary(m))) : h('button', { class: 'btn primary block', onclick: onMachine }, 'Créer ma machine'),
      h('button', { class: 'btn ghost block', onclick: onTools }, icon('mill'), `Bibliothèque d’outils (${tools.list.length})`)));

    const list = h('ul', { class: 'piece-list ops' });
    project.ops.forEach((o, i) => {
      const it = itemOf(o.id);
      const tool = toolOf(o);
      const lvl = !o.enabled ? '' : !it ? '' : it.notes.some((n) => n.level === 'error') ? 'error' : it.notes.some((n) => n.level === 'warn') ? 'warn' : 'ok';
      const en = h('input', { type: 'checkbox', checked: o.enabled, title: 'Activer / désactiver', onclick: (e) => e.stopPropagation() });
      en.addEventListener('change', () => project.updateOp(o.id, (c) => { c.enabled = en.checked; }, en.checked ? 'Activer' : 'Désactiver'));
      const li = h('li', { class: 'piece op-item' + (o.id === project.selectedOp ? ' sel' : '') + (o.enabled ? '' : ' hidden-piece') },
        en,
        h('span', { class: 'swatch', style: { background: opColor(i) } }),
        h('div', { class: 'p-text' },
          h('div', { class: 'p-name' }, `${i + 1}. ${o.name}`),
          h('div', { class: 'p-sub' }, `${tool ? `T${tool.number} ${tool.name}` : 'outil ?'}${it && it.tool ? ` · ${formatDuration(it.time)}` : ''}`)),
        lvl ? h('span', { class: 'status-dot ' + lvl }) : null);
      li.addEventListener('click', () => project.selectOp(o.id));
      list.append(li);
    });
    if (!project.ops.length) list.append(h('li', { class: 'list-empty' }, 'Aucune opération. Ajoute-en une ci-dessous, ou clique sur « Programme type ».'));
    const adds = h('div', { class: 'btn-grid' }, ...ADDS.map(([type, label, extra]) => h('button', { class: 'btn small', title: opType(type).hint, onclick: () => addOp(type, extra) }, icon('plus'), label)));
    const total = current.program ? current.program.items.reduce((s, it) => s + (it.time || 0), 0) : 0;
    leftEl.append(h('section', { class: 'card grow-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Opérations ', h('span', { class: 'count' }, String(project.ops.length))),
        total ? h('span', { class: 'p-sub' }, `≈ ${formatDuration(total)}`) : null),
      list,
      h('div', { class: 'p-sub' }, 'Ajouter :'),
      adds,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', title: 'Dressage, chariotage, perçage / alésage s’il y en a, tronçonnage, avec les outils de la bibliothèque', onclick: templateProgram }, 'Programme type'),
        h('button', { class: 'btn primary', onclick: onSimulate }, icon('play'), 'Simuler'))));
  }

  /** Meilleur outil de la bibliothèque pour une opération. */
  function bestTool(type, extra = {}) {
    const o = { type, ...extra };
    const ok = (t) => opType(type).tools.includes(t.type) && (!toolFilter(o) || toolFilter(o)(t));
    const list = tools.list.filter(ok);
    if (!list.length) return null;
    if (type === 'rough' || type === 'face') return list.sort((a, b) => (b.r || 0) - (a.r || 0))[0];
    if (type === 'finish') return list.sort((a, b) => (a.r || 0) - (b.r || 0))[0];
    if (type === 'part') return list.find((t) => t.type === 'part') || list[0];
    if (type === 'groove') return list.find((t) => t.type === 'groove') || list[0];
    if (type === 'drill') {
      const st = computeSetup(project, machines.current);
      const inner = st.profile && st.profile.inner;
      if (inner) {
        const minR = Math.min(...inner.filter(([, r]) => r > 0.01).map(([, r]) => r));
        const fit = list.filter((t) => t.d / 2 <= minR + 1e-6).sort((a, b) => b.d - a.d);
        if (fit.length) return fit[0];
      }
      return list.sort((a, b) => a.d - b.d)[0];
    }
    return list[0];
  }
  function addOp(type, extra = {}) {
    if (!project.bodies.length) { toast('Importe ou dessine d’abord la pièce (Préparation).', 'warn'); return; }
    const t = bestTool(type, extra);
    project.addOp(defaultOp(type, t ? t.id : null, extra));
  }
  function templateProgram() {
    if (!project.bodies.length) { toast('Importe ou dessine d’abord la pièce (Préparation).', 'warn'); return; }
    const st = computeSetup(project, machines.current);
    const mk = (type, extra = {}) => { const t = bestTool(type, extra); return defaultOp(type, t ? t.id : null, extra); };
    const ops = [mk('face'), mk('rough', { side: 'ext' }), mk('finish', { side: 'ext' })];
    if (st.profile && st.profile.hasBore) ops.push(mk('drill'), mk('rough', { side: 'int' }), mk('finish', { side: 'int' }));
    ops.push(mk('part'));
    project.commit('Programme type', () => { project.ops = [...project.ops, ...ops]; project.selectedOp = ops[0].id; });
    toast('Programme type ajouté : vérifie les outils et les réglages de chaque opération.');
  }

  // ---------------------------------------------------------------- réglages de l'opération
  function renderSide() {
    sideEl.innerHTML = '';
    const o = op();
    if (!o) { sideEl.append(h('section', { class: 'card' }, h('h2', {}, 'Opération'), h('p', { class: 'hint' }, 'Choisis ou ajoute une opération à gauche.'))); return; }
    const t = opType(o.type);
    const tool = toolOf(o);
    const upd = (label, fn, key = null, rerender = false) => { selfEdit = !rerender; project.updateOp(o.id, fn, label, key); selfEdit = false; };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    // Champ numérique : vide = valeur automatique (affichée en grisé)
    const opt = (label, key, placeholder, opts = {}) => {
      const input = h('input', { type: 'number', step: opts.step || 0.1, value: o[key] ?? '', placeholder: placeholder ?? '' });
      input.addEventListener('input', () => {
        const s = input.value.trim();
        const val = s === '' ? null : parseFloat(s);
        if (s !== '' && !isFinite(val)) return;
        upd(label, (c) => { c[key] = val === null ? null : opts.min !== undefined ? Math.max(opts.min, val) : val; }, key);
      });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), h('div', { class: 'unit-input' }, input, h('em', {}, opts.unit ?? 'mm')));
    };
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: o[key], step: opts.step || 0.1, unit: opts.unit ?? 'mm', onInput: (val) => upd(label, (c) => { c[key] = opts.min !== undefined ? Math.max(opts.min, val) : val; }, key) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const check = (label, key, rerender = false) => {
      const cb = h('input', { type: 'checkbox', checked: !!o[key] });
      cb.addEventListener('change', () => upd(label, (c) => { c[key] = cb.checked; }, null, rerender));
      return h('label', { class: 'check' }, cb, label);
    };
    const name = h('input', { type: 'text', value: o.name });
    name.addEventListener('input', () => upd('Nom', (c) => { c.name = name.value; }, 'name'));
    const sideTxt = (o.type === 'rough' || o.type === 'finish' || o.type === 'thread') ? (o.side === 'int' ? ' · intérieur' : ' · extérieur') : '';
    sideEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, t.name + sideTxt),
      h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
      h('p', { class: 'hint small' }, t.hint),
      h('div', { class: 'op-actions' },
        h('button', { class: 'btn small', title: 'Monter', onclick: () => project.moveOp(o.id, -1) }, icon('up')),
        h('button', { class: 'btn small', title: 'Descendre', onclick: () => project.moveOp(o.id, 1) }, icon('down')),
        h('button', { class: 'btn small', onclick: () => project.duplicateOp(o.id) }, icon('copy'), 'Dupliquer'),
        h('button', { class: 'btn small danger', onclick: () => project.removeOp(o.id) }, icon('trash'), 'Supprimer'))));

    // Outil
    const f = toolFilter(o);
    const fits = (x) => t.tools.includes(x.type) && (!f || f(x));
    const compatible = tools.list.filter(fits), others = tools.list.filter((x) => !fits(x));
    const sel = h('select', {},
      ...compatible.map((x) => h('option', { value: x.id, selected: tool && x.id === tool.id }, toolLabel(x))),
      others.length ? h('optgroup', { label: 'Non compatibles' }, ...others.map((x) => h('option', { value: x.id, disabled: true }, toolLabel(x)))) : null);
    sel.addEventListener('change', () => upd('Outil', (c) => { c.toolId = sel.value; }, null, true));
    sideEl.append(section('Outil',
      compatible.length ? h('label', { class: 'field' }, h('span', {}, 'Outil'), sel) : h('p', { class: 'warn' }, `Aucun outil compatible (${t.tools.map(toolTypeName).join(', ').toLowerCase()}) : ajoute-le dans Outils.`),
      tool ? h('div', { class: 'p-sub' }, `${toolTypeName(tool.type)} · ${toolDims(tool)}`) : null,
      h('button', { class: 'link-btn', onclick: onTools }, 'Modifier la bibliothèque d’outils')));

    // Paramètres
    const ap = tool ? `${fmt(tool.ap, 2)} (outil)` : '';
    const zHint = 'Z depuis la face avant de la pièce (négatif vers le mandrin).';
    const p = [];
    if (o.type === 'face') {
      p.push(h('div', { class: 'grid2' },
        num('Face finale (Z)', 'zTo', { hint: zHint }),
        num('Surépaisseur', 'allowZ', { min: 0, hint: 'Laissée sur la face (pour une passe de finition)' }),
        opt('Passe', 'ap', ap, { min: 0.05 })));
    } else if (o.type === 'rough') {
      p.push(h('div', { class: 'grid2' },
        opt('Passe au rayon', 'ap', ap, { min: 0.05 }),
        opt('Fin de passe (Z)', 'zEnd', 'auto', { hint: zHint + ' Vide : derrière la pièce (extérieur) ou fond de l’alésage.' }),
        num('Surépaisseur radiale', 'allowX', { min: 0, step: 0.05 }),
        num('Surépaisseur en Z', 'allowZ', { min: 0, step: 0.05 })),
        check('Usiner aussi les creux (gorges larges, profils rentrants)', 'pockets'));
    } else if (o.type === 'finish') {
      p.push(h('div', { class: 'grid2' },
        opt('Fin de passe (Z)', 'zEnd', 'auto', { hint: zHint }),
        num('Surépaisseur radiale', 'allowX', { min: 0, step: 0.05 }),
        num('Surépaisseur en Z', 'allowZ', { min: 0, step: 0.05 })),
        o.side !== 'int' ? check('Finir aussi la face avant (jusqu’au centre)', 'face') : null);
    } else if (o.type === 'drill') {
      p.push(h('div', { class: 'grid2' },
        opt('Profondeur', 'depth', 'auto', { min: 0.1, hint: 'Depuis la face avant. Vide : d’après l’alésage de la pièce (traversant compris).' }),
        num('Débourrage', 'peck', { min: 0, hint: 'Remonte tous les N mm pour dégager les copeaux (0 = d’un coup)' })),
        check('Brise-copeaux (petit recul au lieu de sortir du trou)', 'chipBreak'));
    } else if (o.type === 'groove') {
      p.push(h('div', { class: 'grid2' },
        num('Zone : de Z', 'zFrom', { hint: zHint + ' Côté avant de la zone.' }),
        opt('à Z', 'zTo', 'arrière de la pièce', { hint: zHint }),
        num('Surépaisseur radiale', 'allowX', { min: 0, step: 0.05 }),
        num('Surépaisseur en Z', 'allowZ', { min: 0, step: 0.05 }),
        num('Débourrage', 'peck', { min: 0, hint: '0 = plongée continue' })),
        check('Passe de finition au profil', 'finish'));
    } else if (o.type === 'thread') {
      const preset = h('select', {}, h('option', { value: '' }, 'Filetage ISO…'), ...METRIC_THREADS.map(([d, pt]) => h('option', { value: `${d}|${pt}` }, `M${d} × ${String(pt).replace('.', ',')}`)));
      preset.addEventListener('change', () => { if (!preset.value) return; const [d, pt] = preset.value.split('|').map(Number); upd('Filetage ISO', (c) => { c.pitch = pt; c.diameter = c.side === 'int' ? d : null; c.name = `Filetage M${d} × ${String(pt).replace('.', ',')}${c.side === 'int' ? ' int.' : ''}`; }, null, true); });
      p.push(
        h('div', { class: 'field' }, h('span', {}, 'Côté'), segmented([['ext', 'Extérieur (vis)'], ['int', 'Intérieur (écrou)']], o.side || 'ext', (v) => upd('Côté du filetage', (c) => { c.side = v; const tt = bestTool('thread', { side: v }); if (tt) c.toolId = tt.id; }, null, true))),
        preset,
        h('div', { class: 'grid2' },
          num('Pas', 'pitch', { min: 0.1, step: 0.05 }),
          opt('Ø nominal', 'diameter', o.side === 'int' ? 'd’après l’alésage' : 'd’après la pièce', { min: 0.5, hint: 'Extérieur : Ø du sommet ; intérieur : Ø nominal de la vis' }),
          num('Début (Z)', 'zFrom', { hint: zHint + ' Côté avant du filetage.' }),
          num('Longueur', 'length', { min: 0.5 }),
          opt('Profondeur', 'depth', 'ISO', { min: 0.01, step: 0.01 }),
          opt('1re passe', 'first', 'auto', { min: 0.01, step: 0.01 }),
          num('Passes à vide', 'springs', { min: 0, step: 1, unit: '' }),
          opt('Course d’élan', 'runIn', 'auto', { min: 0.5, hint: 'Distance avant le filet pour que l’axe prenne sa vitesse' })),
        h('div', { class: 'field' }, h('span', {}, 'Pénétration'), segmented([['flank', 'Sur le flanc (29,5°)'], ['radial', 'Radiale']], o.infeed, (v) => upd('Pénétration', (c) => { c.infeed = v; }))));
    } else if (o.type === 'part') {
      p.push(h('div', { class: 'grid2' },
        opt('Position (Z)', 'z', 'derrière la pièce', { hint: 'Coin gauche de la lame. Vide : la lame touche la face arrière de la pièce.' }),
        num('Débourrage', 'peck', { min: 0, hint: '0 = plongée continue' }),
        num('Ralentir sous le Ø', 'slow', { min: 0, hint: 'Rayon sous lequel l’avance est divisée par deux (fin de coupe)' })));
    }
    sideEl.append(section('Paramètres', ...p));

    // Conditions de coupe
    sideEl.append(section('Conditions de coupe',
      h('div', { class: 'grid2' },
        opt('Vitesse de coupe', 'vc', tool ? String(tool.vc) : '', { unit: 'm/min', step: 5, min: 1 }),
        o.type !== 'thread' ? opt('Avance', 'f', tool ? String(tool.f) : '', { unit: 'mm/tr', step: 0.01, min: 0.001 }) : null),
      h('p', { class: 'hint small' }, 'Vide : valeurs de l’outil (réglables dans Outils, avec le calcul par matière).')));
    sideEl.append(h('section', { class: 'card', id: 'op-result' }));
    updateResult();
  }

  function updateResult() {
    const el = document.getElementById('op-result');
    if (!el) return;
    el.innerHTML = '';
    el.append(h('h2', {}, 'Résultat'));
    const o = op();
    const it = o && itemOf(o.id);
    if (current.computing || current.stale) { el.append(h('p', { class: 'hint' }, current.progress || 'Calcul en cours…')); return; }
    if (!o || !o.enabled) { el.append(h('p', { class: 'hint' }, 'Opération désactivée.')); return; }
    if (!it) { el.append(h('p', { class: 'hint' }, 'Pas encore calculée.')); return; }
    if (it.tool) {
      const v = it.v;
      el.append(h('div', { class: 'sim-facts' },
        fact('Durée', formatDuration(it.time)), fact('Longueur de coupe', `${fmt(it.cut, 0)} mm`), fact('Mouvements', fmt(it.moves.length, 0)),
        fact('Rotation', v.css ? `G96 · ${fmt(v.vc, 0)} m/min` : `${fmt(it.rpm, 0)} tr/min`),
        it.op.type === 'thread' ? fact('Pas', `${fmt(v.pitch, 2)} mm`) : fact('Avance', v.css ? `${fmt(v.f, 3)} mm/tr` : `${fmt(v.f, 3)} mm/tr · ${fmt(v.f * it.rpm, 0)} mm/min`)));
    }
    for (const n of it.notes) el.append(h('div', { class: 'check-line ' + n.level }, h('span', { class: 'status-dot ' + n.level }), n.text));
  }
  const fact = (k, v) => h('div', { class: 'fact' }, h('span', {}, k), h('b', {}, v));

  // ---------------------------------------------------------------- vue 3D
  async function syncScene() {
    const st = computeSetup(project, machines.current);
    await lv.sync();
    lv.setShowMachine(show.machine);
    if (sceneSig !== st) {
      sceneSig = st;
      lv.clearContent(); paths = null;
      if (!st.model) return;
      lv.setWork({ chuckZ: st.chuckZ, stockR: st.stock.r, grip: st.stock.grip });
      lv.content.add(meshObject(st.model, '#7aa2f7', { transparent: true, opacity: 0.35, depthWrite: false }));
      lv.content.add(profileObject(st.profile, '#8a919c'));
      lv.content.add(stockObject(st.stock, 0.07));
    }
    drawPaths();
    if (!fitted && st.model) { setView('dessus'); fitted = true; }
  }
  function drawPaths() {
    if (paths) { lv.content.remove(paths); disposeTree(paths); paths = null; }
    if (!current.program || !current.program.ctx) { lv.setTool(null); return; }
    const items = current.program.items.filter((it) => show.all || it.op.id === project.selectedOp);
    const idx = new Map(project.ops.map((o, i) => [o.id, i]));
    paths = pathsObject(items, project.selectedOp, { rapids: show.rapids, colorOf: (it) => opColor(idx.get(it.op.id) ?? 0) });
    lv.content.add(paths);
    // outil de l'opération choisie, au début de sa première coupe
    const it = itemOf(project.selectedOp);
    if (it && it.tool && it.moves.length) {
      const m = it.moves.find((x) => x.t !== 'r') || it.moves[0];
      lv.setTool(it.tool); lv.setPose({ x: m.x, z: m.z }); lv.showTool(true);
    } else lv.setTool(null);
  }
  function setView(name) {
    if (show.machine && lv.model && name !== 'dessus') lv.setView(name, lv.model.bounds());
    else lv.setView(name);
  }
  function setShow(key, on) { show[key] = on; if (key === 'machine') { lv.setShowMachine(on); } else drawPaths(); }

  function updateStatus() {
    statusEl.innerHTML = '';
    if (current.computing || (current.stale && current.auto)) { statusEl.append(h('span', {}, h('span', { class: 'spinner tiny' }), current.progress || 'Calcul des trajets…')); return; }
    if (current.error) { statusEl.append(h('span', { class: 'error-text' }, 'Erreur de calcul : ' + current.error)); return; }
    const pr = current.program;
    if (!pr || !pr.ctx) return;
    const total = pr.items.reduce((s, it) => s + (it.time || 0), 0);
    statusEl.append(h('span', {}, `${pr.items.length} opération(s)`), h('span', {}, 'Durée estimée ', h('b', {}, formatDuration(total))),
      h('span', {}, `${fmt(pr.items.reduce((s, it) => s + it.moves.length, 0), 0)} mouvements`));
  }

  project.addEventListener('change', (e) => {
    const d = e.detail || {};
    if (d.load) fitted = false;
    if (!viewEl.offsetParent) return;
    renderLeft();
    if (d.select || !selfEdit || d.undo || d.redo || d.load) renderSide();
    if (d.select) drawPaths(); else syncScene();
    updateStatus();
  });
  for (const ev of ['change', 'start', 'progress', 'stale']) current.addEventListener(ev, () => {
    if (!viewEl.offsetParent) return;
    updateStatus();
    if (ev === 'change') { renderLeft(); updateResult(); drawPaths(); }
    if (ev === 'start' || ev === 'progress') updateResult();
  });
  tools.addEventListener('change', () => { if (viewEl.offsetParent) { renderLeft(); renderSide(); } });
  machines.addEventListener('change', () => { if (viewEl.offsetParent) { renderLeft(); syncScene(); } });

  function open() {
    current.setAuto(true);
    renderLeft(); renderSide(); syncScene(); updateStatus();
  }
  function close() { current.setAuto(false); }
  return { viewer, open, close, setView, setShow };
}
