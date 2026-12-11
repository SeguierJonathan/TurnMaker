// TurnMaker — point d'entrée : barre du haut, sections, import des pièces.
import { getThemeMode, setThemeMode, resolvedTheme } from './ui/theme.js';
import { h, icon, toast, busy } from './ui/dom.js';
import { project, makeBody } from './core/project.js';
import { readStep } from './io/step.js';
import { readMeshFile } from './io/meshImport.js';
import { weldMesh, countOpenEdges } from './geometry/mesh.js';
import { machines } from './machine/machineStore.js';
import { defaultMachine } from './machine/machine.js';
import { createProjectMenu } from './ui/projectMenu.js';
import { createPrepPage } from './ui/prepPage.js';
import { createCamPage } from './ui/camPage.js';
import { createSimPage } from './ui/simPage.js';
import { createControlPage } from './ui/controlPage.js';
import { createToolsPage } from './ui/toolsPage.js';
import { createMachinePage } from './ui/machinePage.js';

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------ pages
const prepPage = createPrepPage({ listEl: $('body-list'), countEl: $('body-count'), sideEl: $('prep-side'), viewEl: $('prep-view'), statusEl: $('statusbar'), emptyEl: $('empty-state'), drawBtn: $('btn-draw') });
const camPage = createCamPage({ leftEl: $('cam-left'), sideEl: $('cam-side'), viewEl: $('cam-view'), statusEl: $('cam-status'), onTools: () => showSection('outils'), onSimulate: () => showSection('sim'), onMachine: () => showSection('machine') });
const simPage = createSimPage({ leftEl: $('sim-left'), sideEl: $('sim-side'), viewEl: $('sim-view'), onEdit: () => showSection('cam') });
const controlPage = createControlPage({ leftEl: $('ctl-left'), viewEl: $('ctl-view'), rightEl: $('ctl-right'), onMachine: () => showSection('machine') });
const toolsPage = createToolsPage({ leftEl: $('tools-left'), viewEl: $('tools-view'), rightEl: $('tools-right') });
const machinePage = createMachinePage({ listEl: $('machine-list'), formEl: $('machine-form'), viewEl: $('machine-view'), axesEl: $('machine-axes') });
const viewers = [prepPage, camPage, simPage, controlPage, toolsPage, machinePage].map((p) => p.viewer);

// ------------------------------------------------------------ sections
let section = 'prep';
async function showSection(name) {
  if (name === section) return;
  if (section === 'machine' && !(await machinePage.confirmLeave())) return;
  await machines.ready;
  if (section === 'sim') simPage.pause();
  if (section === 'cam') camPage.close();
  section = name;
  for (const id of ['prep', 'cam', 'sim', 'control', 'outils', 'machine']) $(id).classList.toggle('hidden', id !== name);
  document.querySelectorAll('#steps .step').forEach((b) => b.classList.toggle('active', b.dataset.step === name));
  if (name === 'prep') prepPage.refresh();
  if (name === 'cam') camPage.open();
  if (name === 'sim') simPage.open();
  if (name === 'control') controlPage.open();
  if (name === 'outils') toolsPage.open();
  if (name === 'machine') machinePage.open();
}
document.querySelectorAll('#steps .step').forEach((b) => b.addEventListener('click', () => showSection(b.dataset.step)));

// Barres de vue : boutons de chaque page ; double-clic = vue opposée
const OPPOSITE = { face: 'arriere', dessus: 'dessous', droite: 'gauche' };
const bindViews = (attr, page) => document.querySelectorAll(`[data-${attr}]`).forEach((b) => {
  const v = b.getAttribute(`data-${attr}`);
  b.addEventListener('click', () => page.setView(v));
  if (OPPOSITE[v]) { b.title = 'Double-clic : vue opposée'; b.addEventListener('dblclick', () => page.setView(OPPOSITE[v])); }
});
bindViews('prep-view', prepPage);
bindViews('cam-view', camPage);
bindViews('sim-view', simPage);
bindViews('ctl-view', controlPage);
bindViews('tools-view', toolsPage);
bindViews('machine-view', machinePage);
const bindShow = (attr, page) => document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.addEventListener('click', () => {
  b.classList.toggle('on');
  page.setShow(b.getAttribute(`data-${attr}`), b.classList.contains('on'));
}));
bindShow('prep-show', prepPage);
bindShow('cam-show', camPage);
bindShow('sim-show', simPage);

// Perspective / parallèle (mémorisé)
function setProjection(mode) {
  for (const v of viewers) v.setProjection(mode);
  document.querySelectorAll('[data-projection]').forEach((b) => b.classList.toggle('on', b.dataset.projection === mode));
  localStorage.setItem('tm.projection', mode);
}
document.querySelectorAll('[data-projection]').forEach((b) => b.addEventListener('click', () => setProjection(b.dataset.projection)));
setProjection(localStorage.getItem('tm.projection') === 'ortho' ? 'ortho' : 'perspective');

// ------------------------------------------------------------ thème
const themeButtons = [...document.querySelectorAll('#theme-switch button')];
const themeIcons = { light: 'sun', dark: 'moon', system: 'monitor' };
themeButtons.forEach((b) => { b.append(icon(themeIcons[b.dataset.mode])); b.addEventListener('click', () => setThemeMode(b.dataset.mode)); });
const refreshTheme = () => {
  themeButtons.forEach((b) => b.classList.toggle('on', b.dataset.mode === getThemeMode()));
  for (const v of viewers) v.setTheme(resolvedTheme());
};
document.addEventListener('fm:theme', refreshTheme);
refreshTheme();

// ------------------------------------------------------------ projet
const menu = createProjectMenu({ nameEl: $('project-name'), newBtn: $('btn-new'), openBtn: $('btn-open'), saveBtn: $('btn-save'), onLoaded: () => showSection('prep') });

// ------------------------------------------------------------ import
async function importFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  try {
    if (ext === 'turn') { await menu.openFile(file); return; }
    let items;
    if (['step', 'stp', 'iges', 'igs'].includes(ext)) {
      items = await busy(`Lecture de ${file.name}…`, async () => readStep(await file.arrayBuffer(), file.name, $('step-quality').value));
    } else if (ext === 'stl' || ext === 'obj') {
      items = await busy(`Lecture de ${file.name}…`, async () => {
        const raw = readMeshFile(await file.arrayBuffer(), file.name);
        return [{ name: file.name.replace(/\.[^.]+$/, ''), mesh: weldMesh({ positions: Float64Array.from(raw.positions), indices: raw.indices }) }];
      });
    } else { toast('Format non pris en charge : .' + ext, 'error'); return; }
    if (!items.length) { toast('Aucun volume trouvé dans ce fichier.', 'warn'); return; }
    const first = !project.bodies.length;
    const bodies = items.map((it) => makeBody({ name: it.name, mesh: it.mesh, color: it.color }));
    project.addBodies(bodies, 'Import ' + file.name);
    if (first) project.name = file.name.replace(/\.[^.]+$/, '');
    const open = items.filter((it) => countOpenEdges(it.mesh) > 0).length;
    toast(`${file.name} : ${bodies.length} corps importé(s).`);
    if (open) toast(`${open} corps ne sont pas fermés : vérifie le résultat dans la simulation.`, 'warn', 7000);
    if (section !== 'prep') showSection('prep');
  } catch (e) {
    console.error(e);
    toast(`Import de ${file.name} impossible : ${e.message}`, 'error', 8000);
  }
}
const input = $('file-input');
input.addEventListener('change', () => { for (const f of input.files) importFile(f); input.value = ''; });
const dz = $('dropzone');
dz.querySelector('.dz-icon').append(icon('upload'));
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop' || !e.relatedTarget) dz.classList.remove('drag'); }));
document.addEventListener('drop', (e) => { for (const f of e.dataTransfer.files) importFile(f); });

// ------------------------------------------------------------ annuler / rétablir
const undoBtn = $('btn-undo'), redoBtn = $('btn-redo');
undoBtn.append(icon('undo'));
redoBtn.append(icon('redo'));
const refreshHistory = () => {
  undoBtn.disabled = !project.undoStack.length;
  redoBtn.disabled = !project.redoStack.length;
  undoBtn.title = project.undoStack.length ? `Annuler : ${project.undoStack[project.undoStack.length - 1].label} (Ctrl+Z)` : 'Annuler (Ctrl+Z)';
  redoBtn.title = project.redoStack.length ? `Rétablir : ${project.redoStack[project.redoStack.length - 1].label} (Ctrl+Y)` : 'Rétablir (Ctrl+Y)';
};
project.addEventListener('change', refreshHistory);
undoBtn.addEventListener('click', () => project.undo());
redoBtn.addEventListener('click', () => project.redo());

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (k === 'p' && !ctrl && !e.altKey) { setProjection(viewers[0].projection === 'ortho' ? 'perspective' : 'ortho'); return; }
  if (section === 'machine' || section === 'control') return;
  if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); project.undo(); }
  else if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); project.redo(); }
});

// ------------------------------------------------------------ première visite : une machine par défaut
machines.ready.then(async () => {
  if (!machines.machines.length && !machines.error) {
    const m = await machines.save(defaultMachine('Mon tour'));
    machines.setCurrent(m.id);
    toast('Une machine par défaut a été créée : renseigne les dimensions de la tienne dans la page Machine.', 'ok', 7000);
  }
  prepPage.refresh();
});
refreshHistory();
