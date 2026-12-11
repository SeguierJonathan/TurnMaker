// Page « Commande » : piloter le tour (grblHAL par USB ou FluidNC par WiFi), faire les zéros, lancer le programme.
// LinuxCNC : fichier seulement (à ouvrir dans Axis / Gmoccapy).
import { h, icon, toast, fmt, segmented, busy } from './dom.js';
import { project } from '../core/project.js';
import { computeSetup } from '../cam/setup.js';
import { current } from '../cam/current.js';
import { machines } from '../machine/machineStore.js';
import { usesDiameter } from '../machine/machine.js';
import { meshObject, stockObject } from '../viewer/camScene.js';
import { fluidnc } from '../machine/fluidnc.js';
import { grbl, GrblSerial } from '../machine/grblSerial.js';
import { downloadBlob } from '../io/files.js';
import { formatDuration } from './camPage.js';
import { createLatheView } from './latheView.js';

const STATES = { Idle: 'Prête', Run: 'En marche', Hold: 'En pause', Jog: 'Déplacement', Alarm: 'Alarme', Door: 'Porte ouverte', Check: 'Test', Home: 'Prise d’origine', Sleep: 'Veille' };

export function createControlPage({ leftEl, viewEl, rightEl, onMachine }) {
  const lv = createLatheView(viewEl);
  const viewer = lv.viewer;
  let fitted = false, sceneSig = null;
  const ui = { step: +(localStorage.getItem('tm.jogStep') || 1), feed: +(localStorage.getItem('tm.jogFeed') || 500), rpm: 800, measured: '', faceZ: null };
  const L = {};
  const logLines = [];

  const m = () => machines.current;
  const link = () => (m() && m().controller === 'fluidnc' ? fluidnc : grbl);
  const dia = () => usesDiameter(m());

  for (const drv of [fluidnc, grbl]) {
    drv.addEventListener('state', () => { if (drv === link()) { renderLeft(); renderRight(); } });
    drv.addEventListener('status', (e) => { if (drv === link()) onStatus(e.detail); });
    drv.addEventListener('log', (e) => { if (drv === link()) log(e.detail.text, e.detail.kind); });
    drv.addEventListener('alarm', (e) => { if (drv === link()) toast(`Alarme machine : ${e.detail}. Fais « Déverrouiller » ou une prise d’origine.`, 'error', 8000); });
    drv.addEventListener('stream', (e) => { if (drv === link()) onStream(e.detail); });
  }

  // ---------------------------------------------------------------- panneau de gauche : connexion, position, déplacements
  function renderLeft() {
    leftEl.innerHTML = '';
    const mm = m();
    if (!mm) { leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Machine'), h('p', { class: 'hint' }, 'Crée d’abord ta machine.'), h('button', { class: 'btn primary block', onclick: onMachine }, 'Page Machine'))); return; }
    if (mm.controller === 'linuxcnc') {
      leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'LinuxCNC'),
        h('div', { class: 'p-sub' }, mm.name),
        h('p', { class: 'hint' }, 'LinuxCNC se pilote depuis son propre écran (Axis, Gmoccapy…). Télécharge le fichier .ngc à droite et ouvre-le sur le PC de la machine.'),
        h('p', { class: 'hint small' }, 'Zéros : effleure la face et fais « Toucher » Z = 0 ; pour X, fais une passe, mesure le diamètre et entre-le dans « Toucher » X (en mode diamètre).')));
      return;
    }
    const d = link();
    const on = d.online;
    const usb = mm.controller !== 'fluidnc';
    const host = h('input', { type: 'text', value: mm.connection.host || '', placeholder: '192.168.1.50', disabled: on });
    const connect = async () => {
      try {
        if (usb) await d.connect(null, { baudRate: 115200 });
        else {
          const hv = host.value.trim();
          if (hv !== mm.connection.host) await machines.save({ ...mm, connection: { ...mm.connection, host: hv } });
          await busy(`Connexion à ${hv}…`, () => d.connect(hv, { port: mm.connection.port }));
        }
        toast(`Connecté${d.version ? ` (${d.version})` : ''}.`);
        if (usb && dia()) send('G7');
      } catch (e) { toast(e.message, 'error', 8000); }
    };
    leftEl.append(h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Connexion'), h('span', { class: 'conn-badge ' + d.state }, { online: 'Connectée', connecting: 'Connexion…', offline: 'Déconnectée' }[d.state])),
      h('div', { class: 'p-sub' }, `${mm.name} · ${usb ? 'grblHAL par USB' : 'FluidNC par WiFi'}`),
      !usb ? h('label', { class: 'field' }, h('span', {}, 'Adresse IP'), host) : null,
      usb && !GrblSerial.supported ? h('div', { class: 'warn' }, 'L’USB série demande Chrome ou Edge sur ordinateur.') : null,
      h('div', { class: 'btn-row' }, on
        ? h('button', { class: 'btn', onclick: () => d.disconnect() }, 'Déconnecter')
        : h('button', { class: 'btn primary', onclick: connect, disabled: d.state === 'connecting' }, icon('plug'), usb ? 'Connecter (USB)' : 'Connecter'))));

    // Position et zéros
    L.state = h('div', { class: 'ctl-state' });
    L.dro = h('div', { class: 'dro' });
    const st = computeSetup(project, mm);
    const faceDefault = st.stock && project.setup.originZ !== 'stock' ? st.stock.face : 0;
    const faceZ = h('input', { type: 'number', step: 0.05, value: ui.faceZ ?? fmt3(faceDefault) });
    faceZ.addEventListener('input', () => { ui.faceZ = faceZ.value; });
    const meas = h('input', { type: 'number', step: 0.01, value: ui.measured, placeholder: 'Ø mesuré' });
    meas.addEventListener('input', () => { ui.measured = meas.value; });
    leftEl.append(h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Position (pièce)'), L.state),
      L.dro,
      h('div', { class: 'grid2' },
        h('label', { class: 'field', title: 'Z de la face touchée dans le repère pièce : la surépaisseur de dressage si le zéro est sur la pièce finie' }, h('span', {}, 'Face touchée à Z ='), h('div', { class: 'unit-input' }, faceZ, h('em', {}, 'mm'))),
        h('button', { class: 'btn small', style: { alignSelf: 'end' }, disabled: !on, onclick: () => { const v = parseFloat(faceZ.value) || 0; send(`G10 L20 P1 Z${fmt3(v)}`); } }, 'Zéro Z'),
        h('label', { class: 'field', title: 'Fais une passe de chariotage, mesure le diamètre au pied à coulisse sans bouger X' }, h('span', {}, 'Diamètre mesuré'), h('div', { class: 'unit-input' }, meas, h('em', {}, 'Ø'))),
        h('button', { class: 'btn small', style: { alignSelf: 'end' }, disabled: !on, onclick: () => { const v = parseFloat(meas.value); if (!(v > 0)) { toast('Entre le diamètre mesuré.', 'warn'); return; } send(`G10 L20 P1 X${fmt3(dia() ? v : v / 2)}`); } }, 'Zéro X')),
      h('p', { class: 'hint small' }, 'Z : effleure la face avant du brut avec l’outil, puis « Zéro Z ». X : passe légère sur le diamètre, mesure-le sans bouger X, entre-le puis « Zéro X ». À refaire pour chaque outil (ou utilise les correcteurs d’outil de la machine).')));

    // Déplacements
    const steps = [[0.01, '0,01'], [0.1, '0,1'], [1, '1'], [10, '10']];
    const feed = h('input', { type: 'number', value: ui.feed, step: 50, min: 10 });
    feed.addEventListener('input', () => { const v = +feed.value; if (v > 0) { ui.feed = v; localStorage.setItem('tm.jogFeed', v); } });
    const jb = (cls, title, axis, dir, label) => h('button', { class: 'jog ' + cls, title, disabled: !on, onclick: () => jog(axis, dir) }, label);
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Déplacements'),
      h('div', { class: 'field' }, h('span', {}, 'Pas (mm)'), segmented(steps.map(([v, l]) => [String(v), l]), String(ui.step), (v) => { ui.step = +v; localStorage.setItem('tm.jogStep', v); })),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), h('div', { class: 'unit-input' }, feed, h('em', {}, 'mm/min'))),
      h('div', { class: 'jog-pads' },
        h('div', { class: 'jog-pad' }, h('div', { class: 'jog-title' }, 'X Z'), jb('up', 'X + (s’éloigner de l’axe)', 'X', 1, '▲'), jb('left', 'Z − (vers le mandrin)', 'Z', -1, '◀'), jb('right', 'Z + (vers la contre-pointe)', 'Z', 1, '▶'), jb('down', 'X − (vers l’axe)', 'X', -1, '▼'))),
      h('div', { class: 'btn-row wrap' },
        h('button', { class: 'btn small', disabled: !on, onclick: () => send('$H'), title: 'Prise d’origine ($H)' }, icon('home'), 'Origine'),
        h('button', { class: 'btn small', disabled: !on, onclick: () => send('$X'), title: 'Déverrouiller après une alarme ($X)' }, 'Déverrouiller'),
        h('button', { class: 'btn small', disabled: !on, onclick: goSafe, title: 'Va au point de changement d’outil (devant la pièce, X dégagé)' }, icon('target'), 'Dégager')),
      h('p', { class: 'hint small' }, `Clavier : ← → = Z, ↑ ↓ = X (page Commande ouverte). X ${dia() ? 'au diamètre : un pas de 1 enlève 0,5 mm au rayon' : 'au rayon'}.`)));

    // Broche
    const rpm = h('input', { type: 'number', value: ui.rpm, step: 50, min: 0 });
    rpm.addEventListener('input', () => { ui.rpm = +rpm.value; });
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Broche'),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), h('div', { class: 'unit-input' }, rpm, h('em', {}, 'tr/min'))),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: !on, onclick: () => send(`G97 S${Math.round(Math.min(ui.rpm, mm.spindle.max))} M3`) }, 'M3'),
        h('button', { class: 'btn', disabled: !on, onclick: () => send(`G97 S${Math.round(Math.min(ui.rpm, mm.spindle.max))} M4`) }, 'M4'),
        h('button', { class: 'btn', disabled: !on, onclick: () => send('M5') }, 'Arrêter'))));
    if (d.status) onStatus(d.status);
    else drawDro(null);
  }

  // ---------------------------------------------------------------- panneau de droite : programme, console
  function renderRight() {
    rightEl.innerHTML = '';
    const mm = m();
    const d = link(), on = d.online && mm && mm.controller !== 'linuxcnc';
    const files = current.files || [];
    const f = files[0];
    const total = current.program ? current.program.items.reduce((s, it) => s + (it.time || 0), 0) : 0;
    L.prog = h('div', { class: 'prog-state' });
    const lcnc = mm && mm.controller === 'linuxcnc';
    rightEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Programme'),
      f ? h('div', {},
        h('div', { class: 'sim-facts' },
          h('div', { class: 'fact' }, h('span', {}, 'Fichier'), h('b', {}, f.name)),
          h('div', { class: 'fact' }, h('span', {}, 'Lignes'), h('b', {}, fmt(f.lines, 0))),
          h('div', { class: 'fact' }, h('span', {}, 'Outils'), h('b', {}, f.tools.map((t) => 'T' + t).join(' '))),
          h('div', { class: 'fact' }, h('span', {}, 'Durée estimée'), h('b', {}, formatDuration(total)))),
        lcnc
          ? h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: () => downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.name) }, icon('download'), 'Télécharger le .ngc'))
          : h('div', { class: 'btn-row' },
            h('button', { class: 'btn primary', disabled: !on || !!d.stream, onclick: () => start(f) }, icon('play'), 'Lancer'),
            h('button', { class: 'btn', disabled: !on, onclick: () => d.realtime('hold') }, icon('pause'), 'Pause'),
            h('button', { class: 'btn', disabled: !on, onclick: () => d.realtime('resume') }, 'Reprendre'),
            h('button', { class: 'btn danger', disabled: !on, onclick: stop }, icon('stop'), 'Arrêter')),
        L.prog)
        : h('p', { class: 'hint' }, 'Pas de programme : prépare les opérations dans Usinage.'),
      h('p', { class: 'hint small' }, 'Avant de lancer : clé de mandrin retirée, pièce bien serrée, outils montés et zéros faits, carter fermé. Garde la main près de l’arrêt d’urgence.')));
    if (lcnc) return;
    L.log = h('div', { class: 'ctl-log' });
    const cmd = h('input', { type: 'text', placeholder: 'Commande (ex. G0 X20 Z2, $$, $I)…', disabled: !on });
    cmd.addEventListener('keydown', (e) => { if (e.key === 'Enter' && cmd.value.trim()) { send(cmd.value.trim()); cmd.value = ''; } });
    rightEl.append(h('section', { class: 'card grow-card console-card' }, h('h2', {}, 'Console'), L.log, cmd));
    for (const l of logLines) L.log.append(l);
    L.log.scrollTop = L.log.scrollHeight;
  }

  // ---------------------------------------------------------------- actions
  async function send(line) {
    try { await link().command(line); } catch (e) { toast(e.message, 'error', 6000); }
  }
  function jog(axis, dir) {
    const d = link();
    if (!d.online) return;
    d.command(`$J=G91 G21 ${axis}${fmt3(dir * ui.step)} F${Math.round(ui.feed)}`, { log: false }).catch((e) => toast(e.message, 'error'));
  }
  async function goSafe() {
    const mm = m();
    const st = computeSetup(project, mm);
    const r = st.stock ? st.stock.r + 10 : 30;
    const z = (st.stock ? st.stock.front : 0) + (mm.toolChangeZ || 30) - (st.originZ || 0);
    await send(`G90 G0 X${fmt3(dia() ? 2 * r : r)}`);
    await send(`G0 Z${fmt3(z)}`);
  }
  async function start(f) {
    const d = link();
    const st = d.status && d.status.state;
    if (st && st !== 'Idle') { toast(`La machine n’est pas prête (${STATES[st.split(':')[0]] || st}).`, 'warn'); return; }
    try { d.startStream(f.text); log(`Envoi de ${f.name} (${f.lines} lignes)…`, 'info'); } catch (e) { toast(e.message, 'error'); }
  }
  function stop() { const d = link(); if (d.stream) d.stopStream(); else { d.realtime('hold'); setTimeout(() => d.realtime('reset'), 300); } send('M5').catch(() => {}); }

  function onStream(s) {
    if (!L.prog) return;
    L.prog.innerHTML = '';
    if (s.done) {
      L.prog.append(h('div', { class: 'check-line ' + (s.error ? 'error' : 'ok') }, h('span', { class: 'status-dot ' + (s.error ? 'error' : 'ok') }), s.error ? `Programme interrompu : ${s.error}` : 'Programme envoyé en entier.'));
      renderRight();
      return;
    }
    const pct = s.total ? (s.acked / s.total) * 100 : 0;
    L.prog.append(h('div', { class: 'progress' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'p-sub' }, `Ligne ${fmt(s.acked, 0)} / ${fmt(s.total, 0)} (${fmt(pct, 0)} %)`));
  }

  function onStatus(s) {
    if (L.state) {
      const k = (s.state || '').split(':')[0];
      L.state.textContent = STATES[k] || s.state || '';
      L.state.className = 'ctl-state ' + k.toLowerCase();
    }
    drawDro(s);
    // Tour 3D : position pièce → repère tour
    if (s.wpos) {
      const st = computeSetup(project, m());
      const x = dia() ? s.wpos[0] / 2 : s.wpos[0];
      lv.setPose({ x: Math.max(0, x), z: s.wpos[2] + (st.originZ || 0) });
    }
  }
  function drawDro(s) {
    if (!L.dro) return;
    L.dro.innerHTML = '';
    [['X', 0], ['Z', 2]].forEach(([a, k]) => {
      const w = s && s.wpos ? s.wpos[k] : null, mp = s && s.mpos ? s.mpos[k] : null;
      L.dro.append(h('div', { class: 'dro-axis' }, h('b', {}, a === 'X' && dia() ? 'Ø' : a), h('span', {}, w == null ? '—' : fmt3s(w)), h('em', {}, mp == null ? '' : `machine ${fmt3s(mp)}`)));
    });
  }
  function log(text, kind = 'in') {
    const line = h('div', { class: 'll ' + kind }, text);
    logLines.push(line);
    if (logLines.length > 400) logLines.shift();
    if (L.log) { L.log.append(line); while (L.log.childElementCount > 400) L.log.firstChild.remove(); L.log.scrollTop = L.log.scrollHeight; }
  }

  // Clavier : déplacements
  document.addEventListener('keydown', (e) => {
    if (!viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    const map = { ArrowLeft: ['Z', -1], ArrowRight: ['Z', 1], ArrowUp: ['X', 1], ArrowDown: ['X', -1] };
    const j = map[e.key];
    if (j) { e.preventDefault(); jog(...j); }
  });

  // ---------------------------------------------------------------- vue 3D
  async function syncScene() {
    const mm = m();
    const st = computeSetup(project, mm);
    await lv.sync();
    if (sceneSig !== st) {
      sceneSig = st;
      lv.clearContent();
      if (st.model) {
        lv.setWork({ chuckZ: st.chuckZ, stockR: st.stock.r, grip: st.stock.grip });
        lv.content.add(stockObject(st.stock, 0.5));
        lv.content.add(meshObject(st.model, '#7aa2f7', { transparent: true, opacity: 0.3, depthWrite: false }));
      }
      const t = current.program && current.program.items.find((it) => it.tool);
      lv.setTool(t ? t.tool : null);
      if (st.stock) lv.setPose({ x: st.stock.r + 15, z: st.stock.front + 70 });
    }
    if (!fitted && lv.model) { setView('iso'); fitted = true; }
  }
  function setView(name) { if (lv.model) lv.setView(name, lv.model.bounds()); }

  async function open() {
    renderLeft();
    await current.ensure().catch(() => {});
    renderRight();
    syncScene();
  }
  machines.addEventListener('change', () => { if (viewEl.offsetParent) { renderLeft(); renderRight(); syncScene(); } });
  current.addEventListener('change', () => { if (viewEl.offsetParent) { renderRight(); sceneSig = null; syncScene(); } });

  return { viewer, open, setView };
}

const fmt3 = (v) => String(Math.round(+v * 1000) / 1000);
const fmt3s = (v) => (v >= 0 ? ' ' : '') + v.toFixed(3);
