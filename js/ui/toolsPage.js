// Page « Outils » : bibliothèque d'outils de tour, conditions de coupe par matière, programmes rapides.
import * as THREE from 'three';
import { h, icon, toast, fmt, numberInput, segmented, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { tools, TOOL_TYPES, toolTypeName, toolDims, MATERIALS, INSERTS, cuttingData, rpmFor } from '../cam/tools.js';
import { machines } from '../machine/machineStore.js';
import { toolObject, disposeTree } from '../machine/machineModel.js';
import { computeProgram } from '../cam/plan.js';
import { defaultOp, METRIC_THREADS } from '../cam/ops.js';
import { defaultSetup, makeBody } from '../core/project.js';
import { shaftMesh } from '../geometry/revolve.js';
import { buildGcode } from '../cam/gcode.js';
import { downloadBlob } from '../io/files.js';

const NEW_TOOL = {
  turn: { name: 'Outil à charioter', insert: 'C', insertAngle: 80, kappa: 95, r: 0.8, edge: 12 },
  bore: { name: 'Barre d’alésage', insert: 'D', insertAngle: 55, kappa: 93, r: 0.4, edge: 7, minBore: 10 },
  groove: { name: 'Outil à gorge', width: 3, r: 0.2, depth: 8 },
  part: { name: 'Outil à tronçonner', width: 2, r: 0.1, depth: 20 },
  thread: { name: 'Outil à fileter', angle: 60, width: 6, internal: false },
  drill: { name: 'Foret', d: 8, angle: 118, fluteLen: 60 },
};

export function createToolsPage({ leftEl, viewEl, rightEl }) {
  const viewer = new Viewer(viewEl);
  // repère tour (tourelle avant) : Z du tour le long de X, X du tour vers -Y
  const holder = new THREE.Group();
  holder.matrixAutoUpdate = false;
  holder.matrix.makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0));
  viewer.world.add(holder);
  let selId = tools.list[0] ? tools.list[0].id : null;
  let mat = localStorage.getItem('tm.material') || MATERIALS[0].id;
  let hss = localStorage.getItem('tm.hss') === '1';
  let selfEdit = false;

  const sel = () => tools.get(selId);
  const machineMax = () => (machines.current ? machines.current.spindle.max : 2500);

  function renderLeft() {
    leftEl.innerHTML = '';
    const list = h('ul', { class: 'piece-list' });
    for (const t of tools.list) {
      list.append(h('li', { class: 'piece' + (t.id === selId ? ' sel' : ''), onclick: () => { selId = t.id; renderAll(); } },
        h('span', { class: 'tool-num' }, `T${t.number}`),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, t.name), h('div', { class: 'p-sub' }, `${toolTypeName(t.type)} · ${t.vc} m/min${t.type !== 'thread' ? ` · ${fmt(t.f, 3)} mm/tr` : ''}`))));
    }
    const addSel = h('select', { class: 'grow' }, ...TOOL_TYPES.map(([k, l]) => h('option', { value: k }, l)));
    leftEl.append(h('section', { class: 'card grow-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Bibliothèque d’outils ', h('span', { class: 'count' }, String(tools.list.length)))),
      list,
      h('div', { class: 'btn-row' }, addSel,
        h('button', { class: 'btn', onclick: () => { const type = addSel.value; const t = tools.put({ number: tools.nextNumber(), type, ...NEW_TOOL[type], ...cuttingData({ type, ...NEW_TOOL[type] }, MATERIALS[0]) }); selId = t.id; renderAll(); } }, icon('plus'), 'Ajouter')),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: !sel(), onclick: () => { const s = sel(); const t = tools.put({ ...s, id: undefined, number: tools.nextNumber(), name: s.name + ' (copie)' }); selId = t.id; renderAll(); } }, icon('copy'), 'Dupliquer')),
      h('p', { class: 'hint small' }, 'Les outils sont gardés dans ce navigateur. Le numéro T est la position sur la tourelle (T0101) ou dans ta liste d’outils.')));
  }

  function renderRight() {
    rightEl.innerHTML = '';
    const t = sel();
    if (!t) { rightEl.append(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Ajoute un outil à gauche.'))); return; }
    const upd = (patch, rerender = false) => { selfEdit = !rerender; tools.put({ ...sel(), ...patch }); selfEdit = false; if (rerender) renderAll(); else { renderLeft(); drawTool(); } };
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: t[key], step: opts.step || 0.1, unit: opts.unit ?? 'mm', onInput: (v) => upd({ [key]: opts.min !== undefined ? Math.max(opts.min, v) : v }) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    const name = h('input', { type: 'text', value: t.name });
    name.addEventListener('input', () => upd({ name: name.value }));
    rightEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, `T${t.number} · ${t.name}`),
      h('div', { class: 'dims' }, `${toolTypeName(t.type)} · ${toolDims(t)}`),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn danger', onclick: remove }, icon('trash'), 'Supprimer'))));

    const geo = [];
    if (t.type === 'turn' || t.type === 'bore') {
      const ins = h('select', {}, ...INSERTS.map(([k, a, l]) => h('option', { value: k, selected: k === t.insert }, l)));
      ins.addEventListener('change', () => { const it = INSERTS.find(([k]) => k === ins.value); upd({ insert: it[0], insertAngle: it[1] }, true); });
      geo.push(h('label', { class: 'field' }, h('span', {}, 'Plaquette'), ins),
        h('div', { class: 'grid3' },
          num('Rayon de bec', 'r', { min: 0, step: 0.1 }),
          num('Angle d’attaque κ', 'kappa', { unit: '°', step: 1, min: 45, hint: 'Angle entre l’arête principale et l’axe (93–95° : on peut dresser et remonter un épaulement)' }),
          num('Longueur d’arête', 'edge', { min: 2, step: 1 }),
          t.type === 'bore' ? num('Ø d’alésage mini', 'minBore', { min: 1, hint: 'Plus petit trou où la barre entre' }) : null));
    } else if (t.type === 'groove' || t.type === 'part') {
      geo.push(h('div', { class: 'grid3' },
        num('Largeur de lame', 'width', { min: 0.3 }),
        num('Rayon de coin', 'r', { min: 0, step: 0.05 }),
        num('Profondeur maxi', 'depth', { min: 0.5, hint: 'Plongée maxi au rayon (longueur de lame)' })),
        h('p', { class: 'hint small' }, 'Point piloté : coin gauche de la lame (côté mandrin).'));
    } else if (t.type === 'thread') {
      geo.push(h('div', { class: 'field' }, h('span', {}, 'Filetage'), segmented([['ext', 'Extérieur'], ['int', 'Intérieur']], t.internal ? 'int' : 'ext', (v) => upd({ internal: v === 'int' }, true))),
        h('div', { class: 'grid3' },
          num('Angle du filet', 'angle', { unit: '°', step: 1, min: 29 }),
          num('Largeur de plaquette', 'width', { min: 1 }),
          t.internal ? num('Ø d’alésage mini', 'minBore', { min: 1 }) : null));
    } else if (t.type === 'drill') {
      geo.push(h('div', { class: 'grid3' }, num('Diamètre', 'd', { min: 0.5 }), num('Angle de pointe', 'angle', { unit: '°', step: 1, min: 60 }), num('Longueur utile', 'fluteLen', { min: 2 })));
    }
    if (t.type !== 'drill') {
      const eff = t.type === 'turn' || t.type === 'bore' ? ` · κ effectif ${Math.round((t.kappa || 93) + (t.holderAngle || 0))}°` : '';
      const angleField = num('Angle du porte-outil', 'holderAngle', { unit: '°', step: 1, hint: 'Rotation du porte-outil sur la tourelle, autour du bec. Positif : la pointe se tourne vers le mandrin. Les trajets en tiennent compte.' });
      angleField.querySelector('input').addEventListener('change', () => renderRight());
      geo.push(h('div', { class: 'grid2' }, angleField),
        h('p', { class: 'hint small' }, `Porte-outil tourné sur la tourelle si besoin (0 = droit)${eff}.`));
    }
    rightEl.append(section('Outil',
      h('div', { class: 'grid2' }, num('Numéro (T)', 'number', { step: 1, min: 1, unit: '' }), h('label', { class: 'field' }, h('span', {}, 'Nom'), name)),
      h('div', { class: 'field' }, h('span', {}, 'Type'), (() => { const s = h('select', {}, ...TOOL_TYPES.map(([k, l]) => h('option', { value: k, selected: k === t.type }, l))); s.addEventListener('change', () => upd({ type: s.value, ...NEW_TOOL[s.value], name: t.name }, true)); return s; })()),
      ...geo));
    rightEl.append(section('Conditions de coupe',
      h('div', { class: 'grid3' },
        num('Vitesse de coupe', 'vc', { unit: 'm/min', step: 5, min: 1 }),
        t.type !== 'thread' ? num('Avance', 'f', { unit: 'mm/tr', step: 0.01, min: 0.001 }) : null,
        t.type !== 'drill' && t.type !== 'part' ? num(t.type === 'thread' ? 'Passe maxi' : 'Passe maxi (rayon)', 'ap', { min: 0.02, step: 0.1 }) : null),
      h('p', { class: 'hint small' }, t.type === 'drill' ? `Soit ${fmt(rpmFor(t.vc, t.d, machineMax()), 0)} tr/min pour ce foret.` : `Rotation calculée au diamètre usiné : ${fmt(rpmFor(t.vc, 20, machineMax()), 0)} tr/min à Ø 20, ${fmt(rpmFor(t.vc, 50, machineMax()), 0)} tr/min à Ø 50.`),
      calculator(t, upd)));
    rightEl.append(quickPrograms());
  }

  function calculator(t, upd) {
    const m = MATERIALS.find((x) => x.id === mat) || MATERIALS[0];
    const c = cuttingData(t, m, hss);
    const select = h('select', {}, ...MATERIALS.map((x) => h('option', { value: x.id, selected: x.id === m.id }, x.name)));
    select.addEventListener('change', () => { mat = select.value; localStorage.setItem('tm.material', mat); renderRight(); });
    const cb = h('input', { type: 'checkbox', checked: hss });
    cb.addEventListener('change', () => { hss = cb.checked; localStorage.setItem('tm.hss', hss ? '1' : '0'); renderRight(); });
    const patch = { vc: c.vc, ...(t.type !== 'thread' ? { f: c.f } : {}), ...(c.ap ? { ap: c.ap } : {}) };
    return h('div', { class: 'calc' },
      h('label', { class: 'field' }, h('span', {}, 'Calcul pour la matière'), select),
      h('label', { class: 'check' }, cb, 'Outil en acier rapide (HSS) au lieu du carbure'),
      h('div', { class: 'sim-facts' },
        h('div', { class: 'fact' }, h('span', {}, 'Vitesse de coupe'), h('b', {}, `${fmt(c.vc, 0)} m/min`)),
        t.type !== 'thread' ? h('div', { class: 'fact' }, h('span', {}, 'Avance'), h('b', {}, `${fmt(c.f, 3)} mm/tr`)) : null,
        c.ap ? h('div', { class: 'fact' }, h('span', {}, 'Passe'), h('b', {}, `${fmt(c.ap, 2)} mm`)) : null),
      h('button', { class: 'btn small', onclick: () => upd(patch, true) }, 'Appliquer à l’outil'),
      h('p', { class: 'hint small' }, 'Valeurs de départ pour un petit tour : écoute la coupe, regarde les copeaux et ajuste.'));
  }

  async function remove() {
    const t = sel();
    const r = await choiceDialog({ title: 'Supprimer l’outil', message: h('span', {}, 'Supprimer ', h('b', {}, `T${t.number} ${t.name}`), ' ? Les opérations qui l’utilisent prendront un autre outil.'), buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'ok', kind: 'danger' }] });
    if (r !== 'ok') return;
    tools.remove(t.id);
    selId = tools.list[0] ? tools.list[0].id : null;
    renderAll();
  }

  // ---------------------------------------------------------------- programmes rapides
  const quick = { kind: 'face', D: 40, depth: 1, d: 30, L: 30, thread: '10|1.5', tL: 15, ...(JSON.parse(localStorage.getItem('tm.quick') || 'null') || {}) };
  function quickPrograms() {
    const save = () => localStorage.setItem('tm.quick', JSON.stringify(quick));
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: quick[key], step: opts.step || 1, unit: opts.unit ?? 'mm', onInput: (v) => { quick[key] = v; save(); } });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    let body;
    if (quick.kind === 'face') {
      body = [h('div', { class: 'grid2' }, num('Ø de la barre', 'D'), num('Épaisseur à enlever', 'depth', { step: 0.1 })),
        h('p', { class: 'hint small' }, 'Dresse la face de la barre jusqu’au centre. Z0 = face finie.')];
    } else if (quick.kind === 'turn') {
      body = [h('div', { class: 'grid3' }, num('Ø de la barre', 'D'), num('Ø final', 'd', { step: 0.5 }), num('Longueur', 'L')),
        h('p', { class: 'hint small' }, 'Ébauche puis finition d’un diamètre depuis la face (Z0), sur la longueur donnée.')];
    } else {
      const s = h('select', {}, ...METRIC_THREADS.map(([d, p]) => h('option', { value: `${d}|${p}`, selected: `${d}|${p}` === quick.thread }, `M${d} × ${String(p).replace('.', ',')}`)));
      s.addEventListener('change', () => { quick.thread = s.value; save(); });
      body = [h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'Filetage'), s), num('Longueur', 'tL')),
        h('p', { class: 'hint small' }, 'Filetage extérieur depuis la face (Z0) sur une barre déjà au diamètre. Il faut un codeur de broche.')];
    }
    return h('section', { class: 'card' },
      h('h2', {}, 'Programmes rapides'),
      segmented([['face', 'Dressage'], ['turn', 'Chariotage'], ['thread', 'Filetage']], quick.kind, (v) => { quick.kind = v; save(); renderRight(); }),
      ...body,
      h('button', { class: 'btn primary', onclick: makeQuick }, icon('download'), 'Télécharger le G-code'));
  }

  function pick(types, pred = () => true) {
    const s = sel();
    if (s && types.includes(s.type) && pred(s)) return s;
    return tools.list.find((t) => types.includes(t.type) && pred(t)) || null;
  }

  async function makeQuick() {
    const m = machines.current;
    if (!m) { toast('Crée d’abord ta machine.', 'warn'); return; }
    let steps, setup = defaultSetup(), ops, name;
    setup.axis = 'z';
    if (quick.kind === 'face') {
      const t = pick(['turn']);
      if (!t) { toast('Il faut un outil à charioter.', 'warn'); return; }
      steps = [{ d: quick.D, len: 30, ch: 0 }];
      setup.stock = { ...setup.stock, mode: 'manual', d: quick.D, face: Math.max(0.05, quick.depth) };
      ops = [defaultOp('face', t.id)];
      name = 'dressage';
    } else if (quick.kind === 'turn') {
      const t = pick(['turn']);
      if (!t || quick.d >= quick.D) { toast(t ? 'Le Ø final doit être plus petit que la barre.' : 'Il faut un outil à charioter.', 'warn'); return; }
      const fin = tools.list.filter((x) => x.type === 'turn').sort((a, b) => a.r - b.r)[0];
      steps = [{ d: quick.d, len: quick.L, ch: 0 }, { d: quick.D, len: 15, ch: 0 }];
      setup.stock = { ...setup.stock, mode: 'manual', d: quick.D, face: 0 };
      const rough = defaultOp('rough', t.id, { side: 'ext' });
      rough.zEnd = -quick.L;
      const finish = defaultOp('finish', fin.id, { side: 'ext' });
      finish.zEnd = -quick.L;
      ops = [rough, finish];
      name = `chariotage_D${quick.d}`;
    } else {
      const t = pick(['thread'], (x) => !x.internal);
      if (!t) { toast('Il faut un outil à fileter extérieur.', 'warn'); return; }
      if (!m.spindle.encoder) toast('La machine n’a pas de codeur de broche : le filetage G33 ne marchera pas.', 'warn', 7000);
      const [d, p] = quick.thread.split('|').map(Number);
      steps = [{ d, len: quick.tL + 5, ch: 0 }];
      setup.stock = { ...setup.stock, mode: 'manual', d, face: 0 };
      ops = [defaultOp('thread', t.id, { side: 'ext', pitch: p, zFrom: 0, length: quick.tL })];
      name = `filetage_M${d}x${p}`;
    }
    const body = { ...makeBody({ name, mesh: shaftMesh(steps, []) }), id: 'q' + Date.now().toString(36) };
    const fake = { name, bodies: [body], setup, ops };
    try {
      const prog = await computeProgram(fake, m);
      const errs = prog.items.flatMap((it) => it.notes).filter((n) => n.level === 'error');
      if (errs.length || !prog.ctx) { toast(errs[0] ? errs[0].text : 'Programme impossible.', 'error', 7000); return; }
      const files = buildGcode(prog, m, name);
      for (const f of files) downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.name);
      toast(`${files[0].name} : ${fmt(files[0].lines, 0)} lignes.`);
    } catch (e) { toast('Erreur : ' + e.message, 'error', 7000); }
  }

  // ---------------------------------------------------------------- vue 3D de l'outil
  function drawTool() {
    for (const c of [...holder.children]) { holder.remove(c); disposeTree(c); }
    const t = sel();
    if (!t) return;
    holder.add(toolObject(t, { post: false }));
  }
  function setView(name) {
    const b = new THREE.Box3().setFromObject(holder);
    if (b.isEmpty()) return;
    b.expandByScalar(5);
    viewer.setView(name, { min: b.min.toArray(), max: b.max.toArray(), size: b.getSize(new THREE.Vector3()).toArray(), center: b.getCenter(new THREE.Vector3()).toArray() });
  }

  function renderAll() { renderLeft(); renderRight(); drawTool(); }
  tools.addEventListener('change', () => { if (!selfEdit) { if (!sel()) selId = tools.list[0] ? tools.list[0].id : null; renderLeft(); } });

  function open() { if (!sel()) selId = tools.list[0] ? tools.list[0].id : null; renderAll(); setView('dessus'); }
  return { viewer, open, setView, select: (id) => { selId = id; } };
}
