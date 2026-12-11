// Page « Simulation & G-code » : enlèvement de matière au tour (avant / lecture / après / écart à la pièce) et fichier G-code.
import { h, icon, toast, busy, fmt, segmented } from './dom.js';
import { project } from '../core/project.js';
import { current } from '../cam/current.js';
import { createSim } from '../cam/sim.js';
import { machines } from '../machine/machineStore.js';
import { CONTROLLERS, TOOL_CHANGES, usesDiameter } from '../machine/machine.js';
import { SimPartMesh, meshObject, pathsObject, opColor, originObject } from '../viewer/camScene.js';
import { downloadBlob } from '../io/files.js';
import { formatDuration } from './camPage.js';
import { createLatheView } from './latheView.js';

export function createSimPage({ leftEl, sideEl, viewEl, onEdit }) {
  const lv = createLatheView(viewEl);
  const viewer = lv.viewer;
  const show = { machine: true, paths: false, model: false };
  const S = { sim: null, prog: null, stockMesh: null, objs: {}, t: 0, playing: false, speed: 5, mode: 'avant', lastK: -1, file: 0, toolId: undefined };
  let fitted = false;

  const bar = buildBar();
  viewEl.append(bar.el);
  const code = buildCode();

  // ---------------------------------------------------------------- calcul
  async function open() {
    const prog = await busy('Calcul des trajets…', () => current.ensure());
    if (!prog || !prog.ctx) { S.sim = null; S.prog = prog; renderLeft(); renderSide(); clearScene(); return; }
    if (S.prog !== prog || !S.sim) {
      S.prog = prog;
      S.sim = await busy('Simulation de l’enlèvement de matière…', async () => createSim(prog, project.setup.quality));
      S.t = 0; S.playing = false; S.lastK = -1; S.file = 0;
      if (S.mode === 'lecture') S.mode = 'avant';
      await lv.sync();
      buildScene();
    }
    renderLeft();
    renderSide();
    await lv.sync();
    lv.setShowMachine(show.machine);
    S.toolId = undefined;
    apply();
  }
  current.addEventListener('stale', () => { if (viewEl.offsetParent) { pause(); open(); } });

  function clearScene() {
    lv.clearContent();
    S.stockMesh = null; S.objs = {};
  }

  function buildScene() {
    clearScene();
    const ctx = S.prog.ctx, st = ctx.setup;
    lv.setWork({ chuckZ: st.chuckZ, stockR: st.stock.r, grip: st.stock.grip });
    const root = lv.content;
    S.stockMesh = new SimPartMesh(S.sim);
    root.add(S.stockMesh.root);
    const ghost = meshObject(st.model, '#7aa2f7', { transparent: true, opacity: 0.35, depthWrite: false });
    ghost.visible = show.model;
    root.add(ghost);
    const idx = new Map(project.ops.map((o, i) => [o.id, i]));
    const paths = pathsObject(S.prog.items, null, { colorOf: (it) => opColor(idx.get(it.op.id) ?? 0) });
    paths.visible = show.paths;
    root.add(paths);
    root.add(originObject(ctx.originZ || 0, Math.max(8, Math.min(25, st.stock.d * 0.4))));
    S.objs = { ghost, paths };
    S.stockMesh.update(S.sim.init); // pour le cadrage de la vue
    S.lastK = -1;
    if (!fitted) { setView('iso'); fitted = true; }
  }

  // ---------------------------------------------------------------- affichage d'un instant
  function apply() {
    const sim = S.sim;
    if (!sim || !S.stockMesh) { bar.el.classList.add('hidden'); return; }
    bar.el.classList.toggle('hidden', S.mode !== 'lecture');
    let Z, pose = null;
    if (S.mode === 'avant') Z = sim.init;
    else if (S.mode === 'apres' || S.mode === 'compare') Z = sim.final;
    else {
      pose = sim.pose(S.t);
      Z = pose ? sim.at(pose.k, pose.frac) : sim.init;
    }
    S.stockMesh.setMode(S.mode === 'compare' ? 'compare' : 'stock');
    const key = S.mode === 'lecture' ? `l${pose ? pose.k + ':' + Math.round(pose.frac * 20) : 0}` : S.mode;
    if (key !== S.lastK) {
      S.stockMesh.update(Z, S.mode === 'compare' ? sim.compare(sim.final) : null);
      S.lastK = key;
    }
    // Outil (sur le chariot)
    const ctx = S.prog.ctx, st = ctx.setup;
    const it = pose ? S.prog.items[pose.item] : null;
    const tool = it ? it.tool : null;
    const tid = tool ? tool.id : null;
    if (tid !== S.toolId) { lv.setTool(tool); S.toolId = tid; }
    if (pose) lv.setPose({ x: pose.x, z: pose.z });
    else lv.setPose({ x: st.stock.r + 15, z: st.stock.front + 70 });
    const dia = usesDiameter(machines.current);
    const oz = ctx.originZ || 0;
    // Barre de lecture et G-code
    bar.slider.value = sim.total ? Math.round((S.t / sim.total) * 1000) : 0;
    bar.time.textContent = `${formatDuration(S.t)} / ${formatDuration(sim.total)}`;
    bar.play.innerHTML = ''; bar.play.append(icon(S.playing ? 'pause' : 'play'));
    bar.readout.textContent = pose && it ? `${it.op.name} · T${tool.number} · X${fmt(dia ? 2 * pose.x : pose.x, 3)}${dia ? ' (Ø)' : ''} Z${fmt(pose.z - oz, 3)}${pose.t === 'r' ? ' · rapide' : pose.t === 't' ? ' · filetage' : ''}` : '';
    code.highlight(pose ? pose.k : -1);
  }

  // ---------------------------------------------------------------- lecture
  let raf = null, lastTs = 0;
  function loop(ts) {
    if (!S.playing) { raf = null; return; }
    const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    S.t = Math.min(S.sim.total, S.t + dt * S.speed);
    if (S.t >= S.sim.total) S.playing = false;
    spin(dt);
    apply();
    raf = requestAnimationFrame(loop);
  }
  // Rotation de la broche pendant la lecture : vitesse programmée × vitesse de lecture, plafonnée pour rester
  // lisible à l'écran (une vraie broche à 1 500 tr/min ne se verrait pas tourner). Sens M3 ou M4.
  let spinA = 0;
  function spin(dt) {
    const p = S.sim.pose(S.t);
    const it = p ? S.prog.items[p.item] : null;
    if (!it || !it.tool) return;
    const m = machines.current;
    const dir = m && m.spindle.dir === 'M4' ? 1 : -1;
    const rev = Math.min(2.5, ((it.rpm || 0) / 60) * S.speed * 0.02 + 0.6);   // tours par seconde affichés
    spinA = (spinA + dir * rev * 2 * Math.PI * dt) % (2 * Math.PI);
    setSpin(spinA);
  }
  function setSpin(a) {
    if (lv.model) lv.model.setSpindle(a);
    if (S.stockMesh) S.stockMesh.root.rotation.z = a;
  }

  function play() {
    if (!S.sim) return;
    if (S.mode !== 'lecture') setMode('lecture', false);
    if (S.t >= S.sim.total) S.t = 0;
    S.playing = true; lastTs = 0;
    if (!raf) raf = requestAnimationFrame(loop);
    renderLeft();
    apply();
  }
  function pause() { S.playing = false; if (S.sim) apply(); }
  function togglePlay() { if (S.playing) pause(); else play(); }
  function setMode(m, rerender = true) {
    S.mode = m;
    if (m !== 'lecture') S.playing = false;
    if (rerender) renderLeft();
    apply();
  }

  function buildBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...[1, 2, 5, 10, 20, 50].map((v) => h('option', { value: v, selected: v === 5 }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const end = h('button', { class: 'icon-btn', title: 'Aller à la fin' }, icon('redo'));
    const prevL = h('button', { class: 'icon-btn', title: 'Mouvement précédent (↑)' }, icon('chevronLeft'));
    const nextL = h('button', { class: 'icon-btn', title: 'Mouvement suivant (↓)' }, icon('chevron'));
    const readout = h('span', { class: 'sim-readout-line' });
    const el = h('div', { class: 'sim-bar hidden' }, restart, prevL, play, nextL, end, slider, time, speed, readout);
    play.addEventListener('click', togglePlay);
    restart.addEventListener('click', () => { S.t = 0; pause(); });
    end.addEventListener('click', () => { if (S.sim) { S.t = S.sim.total; pause(); } });
    prevL.addEventListener('click', () => stepMove(-1));
    nextL.addEventListener('click', () => stepMove(1));
    slider.addEventListener('input', () => { if (!S.sim) return; S.t = (slider.value / 1000) * S.sim.total; apply(); });
    speed.addEventListener('change', () => { S.speed = +speed.value; speed.blur(); });
    return { el, play, slider, time, readout };
  }
  function stepMove(d) {
    if (!S.sim) return;
    pause();
    const p = S.sim.pose(S.t);
    const k = Math.max(0, Math.min(S.sim.moves.length - 1, (p ? p.k : 0) + (d > 0 ? 1 : p && p.frac > 0 ? 0 : -1)));
    S.t = S.sim.times[k];
    if (S.mode !== 'lecture') setMode('lecture');
    apply();
  }
  function goMove(k) { if (!S.sim) return; pause(); S.t = S.sim.times[Math.max(0, Math.min(S.sim.times.length - 1, k + 1))]; if (S.mode !== 'lecture') setMode('lecture'); apply(); }

  // ---------------------------------------------------------------- panneau de gauche
  const fact = (k, v) => h('div', { class: 'fact' }, h('span', {}, k), h('b', {}, v));
  function renderLeft() {
    leftEl.innerHTML = '';
    const prog = S.prog;
    if (!prog || !prog.ctx) {
      leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Simulation'), h('p', { class: 'hint' }, (prog && prog.checks && prog.checks[0] && prog.checks[0].text) || 'Rien à simuler : importe une pièce et ajoute des opérations.'), h('button', { class: 'btn block', onclick: onEdit }, 'Aller à Usinage')));
      return;
    }
    const sim = S.sim, m = machines.current;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Avant / après'),
      segmented([['avant', 'Avant'], ['lecture', 'Lecture'], ['apres', 'Après'], ['compare', 'Écart']], S.mode, (v) => { if (v === 'lecture') play(); else setMode(v); }),
      S.mode === 'compare' ? h('div', { class: 'legend-row' },
        h('span', {}, h('i', { class: 'lg', style: { background: '#5a8cf0' } }), 'matière restante'),
        h('span', {}, h('i', { class: 'lg', style: { background: '#4db34d' } }), 'à la cote (± 0,05)'),
        h('span', {}, h('i', { class: 'lg', style: { background: '#db3340' } }), 'pièce entamée')) : null,
      h('p', { class: 'hint small' }, S.mode === 'avant' ? 'Le brut avant usinage, dans le mandrin.' : S.mode === 'lecture' ? 'L’outil enlève la matière, opération après opération (Espace : lecture / pause).' : S.mode === 'apres' ? 'La pièce à la fin du programme.' : 'Écart entre la pièce usinée et la pièce dessinée (filetages exclus).')));
    const sum = sim.summary();
    const errs = [...(prog.checks || []), ...prog.items.flatMap((it) => it.notes.map((n) => ({ ...n, text: `${it.op.name} : ${n.text}` })))].filter((c) => c.level !== 'ok');
    const coll = sim.collisions;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Programme'),
      h('div', { class: 'sim-facts' },
        fact('Machine', m ? m.name : '—'),
        fact('Opérations', String(prog.items.length)),
        fact('Outils', [...new Set(prog.items.filter((i) => i.tool).map((i) => 'T' + i.tool.number))].join(' ') || '—'),
        fact('Durée estimée', formatDuration(sim.total)),
        fact('Zéro pièce', prog.ctx.originZ ? 'Z0 face avant du brut' : 'Z0 face avant de la pièce'),
        fact('Matière restante', `${fmt(sum.left * 100, 1)} % du profil (max ${fmt(sum.maxLeft, 2)} mm)`),
        fact('Pièce entamée', sum.gouge > 0.0005 ? `${fmt(sum.gouge * 100, 2)} % (max ${fmt(sum.maxGouge, 2)} mm)` : 'non'),
        ...(sim.final.threads || []).map((th) => fact('Filetage', `${th.ext ? 'Ø' : 'Ø int. '}${fmt(2 * (th.ext ? th.major : th.minor), 2)} × ${fmt(th.pitch, 2)} · profondeur ${fmt(th.depth, 2)} mm`))),
      h('button', { class: 'btn ghost block', onclick: onEdit }, 'Modifier les opérations')));
    const checks = h('section', { class: 'card' }, h('h2', {}, 'Vérifications'));
    if (!errs.length && !coll.length) checks.append(h('div', { class: 'check-line ok' }, h('span', { class: 'status-dot ok' }), 'Aucun problème détecté.'));
    for (const c of coll.slice(0, 8)) checks.append(h('div', { class: 'check-line error clickable', onclick: () => goMove(c.k - 1) }, h('span', { class: 'status-dot error' }), `${c.text} (cliquer pour voir)`));
    if (coll.length > 8) checks.append(h('div', { class: 'p-sub' }, `… et ${coll.length - 8} autre(s).`));
    for (const c of errs) checks.append(h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text));
    leftEl.append(checks);
    const ops = h('ul', { class: 'piece-list' });
    let acc = 0;
    prog.items.forEach((it) => {
      const k0 = acc; acc += it.tool ? it.moves.length : 0;
      const i = project.ops.findIndex((o) => o.id === it.op.id);
      ops.append(h('li', { class: 'piece', onclick: () => goMove(k0) },
        h('span', { class: 'swatch', style: { background: opColor(i) } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, it.op.name), h('div', { class: 'p-sub' }, `${it.tool ? 'T' + it.tool.number : '—'} · ${formatDuration(it.time)}`))));
    });
    leftEl.append(h('section', { class: 'card grow-card' }, h('h2', {}, 'Opérations'), ops));
  }

  // ---------------------------------------------------------------- G-code (à droite)
  function renderSide() {
    const files = current.files || [];
    code.setFile(files[0] || null);
    const head = sideEl.querySelector('.gc-files');
    head.innerHTML = '';
    if (!files.length) { head.append(h('p', { class: 'hint' }, machines.current ? 'Pas de G-code.' : 'Crée d’abord ta machine (page Machine).')); return; }
    const m = machines.current;
    const f = files[0];
    const ctl = CONTROLLERS.find((c) => c.id === m.controller), tc = TOOL_CHANGES.find(([k]) => k === m.toolChange);
    head.append(h('div', { class: 'sim-facts' }, fact('Fichier', f.name), fact('Contrôleur', ctl ? ctl.short || ctl.name : m.controller), fact('Changement d’outil', tc ? tc[1] : m.toolChange), fact('X', usesDiameter(m) ? 'au diamètre' : 'au rayon'), fact('Lignes', fmt(f.lines, 0))),
      h('div', { class: 'row gc-actions' },
        h('button', { class: 'btn primary', onclick: () => downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.name) }, icon('download'), 'Télécharger'),
        h('button', { class: 'btn', onclick: async () => { await navigator.clipboard.writeText(f.text); toast('G-code copié.'); } }, icon('copy'), 'Copier')));
  }

  function buildCode() {
    const files = h('section', { class: 'card gc-files-card' }, h('h2', {}, 'Fichier G-code'), h('div', { class: 'gc-files' }));
    const counter = h('span', { class: 'gc-counter' });
    const scroller = h('div', { class: 'gc-lines virtual' });
    const spacer = h('div', { class: 'gc-spacer' });
    const win = h('div', { class: 'gc-window' });
    scroller.append(spacer, win);
    sideEl.append(files, h('section', { class: 'card gc-card' }, h('div', { class: 'gc-head' }, h('h2', {}, 'G-code'), counter), scroller,
      h('div', { class: 'p-sub' }, 'Clique une ligne pour y aller · ↑ ↓ pas à pas · Espace lecture')));
    const RH = 18;
    let file = null, cur = -1;
    const kind = (t) => (t.startsWith('(') ? 'comment' : /^G0\b|^X|^Z/.test(t) && !/G1|G33/.test(t) ? 'rapid' : /^(S|M|T|G4|G9[5-7])/.test(t) ? 'setup' : 'cut');
    function render() {
      win.innerHTML = '';
      if (!file) return;
      const first = Math.max(0, Math.floor(scroller.scrollTop / RH) - 5);
      const n = Math.ceil(scroller.clientHeight / RH) + 10;
      win.style.transform = `translateY(${first * RH}px)`;
      for (let i = first; i < Math.min(file.rows.length, first + n); i++) {
        const t = file.rows[i];
        const mm = t.match(/^([^(]*)(\(.*\))?$/) || [t, t, ''];
        win.append(h('div', { class: 'gl k-' + kind(t) + (i === cur ? ' cur' : ''), 'data-i': i, style: { height: RH + 'px' } },
          h('span', { class: 'ln' }, String(i + 1)), h('span', { class: 'tx' }, mm[1], mm[2] ? h('span', { class: 'cm' }, mm[2]) : null)));
      }
    }
    scroller.addEventListener('scroll', render);
    new ResizeObserver(render).observe(scroller);
    scroller.addEventListener('click', (e) => {
      const row = e.target.closest('.gl');
      if (!row || !file) return;
      const line = +row.dataset.i;
      let k = -1;
      for (let q = 0; q < file.moveLine.length; q++) if (file.moveLine[q] >= line) { k = q; break; }
      if (k >= 0) goMove(k - 1);
    });
    return {
      setFile(f) { file = f; cur = -1; spacer.style.height = f ? f.rows.length * RH + 'px' : '0'; scroller.scrollTop = 0; render(); counter.textContent = f ? `${fmt(f.rows.length, 0)} lignes` : ''; },
      highlight(k) {
        if (!file) return;
        const line = k >= 0 && k + 1 < file.moveLine.length ? file.moveLine[k + 1] : -1;
        if (line === cur) return;
        cur = line;
        counter.textContent = line >= 0 ? `ligne ${fmt(line + 1, 0)} / ${fmt(file.rows.length, 0)}` : `${fmt(file.rows.length, 0)} lignes`;
        if (line >= 0) {
          const top = line * RH, hgt = scroller.clientHeight;
          if (top < scroller.scrollTop + RH || top > scroller.scrollTop + hgt - 2 * RH) scroller.scrollTop = top - hgt / 3;
        }
        render();
      },
    };
  }

  // ---------------------------------------------------------------- vues
  function setView(name) {
    if (!S.prog || !S.prog.ctx) return;
    if (name === 'brut' || name === 'iso' || !show.machine || !lv.model) lv.setView(name === 'brut' ? 'iso' : name);
    else lv.setView(name, lv.model.bounds());
  }
  async function setShow(key, on) {
    show[key] = on;
    if (key === 'machine') lv.setShowMachine(on);
    if (key === 'paths' && S.objs.paths) S.objs.paths.visible = on;
    if (key === 'model' && S.objs.ghost) S.objs.ghost.visible = on;
  }

  document.addEventListener('keydown', (e) => {
    if (!viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowDown' || e.code === 'ArrowRight') { e.preventDefault(); stepMove(1); }
    else if (e.code === 'ArrowUp' || e.code === 'ArrowLeft') { e.preventDefault(); stepMove(-1); }
  });

  return { viewer, open, pause, setView, setShow };
}
