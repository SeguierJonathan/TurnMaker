// Nouveau / Ouvrir / Enregistrer un projet TurnMaker (.turn).
// Sous Edge / Chrome, « Enregistrer » réécrit directement le même fichier (File System Access API) ;
// ailleurs, le projet est téléchargé.
import { h, icon, toast, busy, choiceDialog } from './dom.js';
import { project, makeBody } from '../core/project.js';
import { tools } from '../cam/tools.js';
import { encodeProject, decodeProject, PROJECT_EXT, downloadBlob, safeFileName } from '../io/files.js';

const FILE_TYPES = [{ description: 'Projet TurnMaker', accept: { 'application/x-turnmaker': [PROJECT_EXT] } }];
const canPick = typeof window.showSaveFilePicker === 'function';

export function createProjectMenu({ nameEl, newBtn, openBtn, saveBtn, onLoaded }) {
  const state = { handle: null, revision: 0, savedRevision: 0 };
  const dirty = () => state.revision !== state.savedRevision && project.bodies.length > 0;

  newBtn.append(icon('filePlus'));
  openBtn.append(icon('folder'));
  saveBtn.append(icon('save'));

  function refresh() {
    nameEl.textContent = project.name;
    nameEl.classList.toggle('dirty', dirty());
    document.title = `${dirty() ? '• ' : ''}${project.name} — TurnMaker`;
  }
  project.addEventListener('change', (e) => { if (!e.detail || (!e.detail.load && !e.detail.select)) state.revision++; refresh(); });

  async function confirmDiscard() {
    if (!dirty()) return true;
    const r = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'Le projet ', h('b', {}, project.name), ' a été modifié. Veux-tu l’enregistrer avant de continuer ?'),
      buttons: [{ label: 'Annuler', value: 'cancel', kind: 'ghost' }, { label: 'Ne pas enregistrer', value: 'discard' }, { label: 'Enregistrer', value: 'save', kind: 'primary' }],
    });
    if (r === 'save') return save();
    return r === 'discard';
  }

  async function newProject() {
    if (!(await confirmDiscard())) return;
    project.load({ name: 'Sans titre', bodies: [], ops: [] });
    state.handle = null; state.savedRevision = state.revision;
    refresh();
  }

  async function save(saveAs = false) {
    if (!project.bodies.length) { toast('Rien à enregistrer : le projet est vide.', 'warn'); return false; }
    try {
      const used = new Set(project.ops.map((o) => o.toolId));
      const blob = await busy('Enregistrement…', () => encodeProject({ name: project.name, bodies: project.bodies, setup: project.setup, ops: project.ops, tools: tools.list.filter((t) => used.has(t.id)) }));
      if (canPick) {
        let handle = saveAs ? null : state.handle;
        if (!handle) {
          try { handle = await window.showSaveFilePicker({ suggestedName: safeFileName(project.name) + PROJECT_EXT, types: FILE_TYPES }); }
          catch (e) { if (e.name === 'AbortError') return false; throw e; }
        }
        const w = await handle.createWritable();
        await w.write(blob); await w.close();
        state.handle = handle;
        project.name = handle.name.replace(/\.turn$/i, '');
      } else downloadBlob(blob, safeFileName(project.name) + PROJECT_EXT);
      state.savedRevision = state.revision;
      refresh();
      toast(`Projet enregistré (${Math.max(1, Math.round(blob.size / 1024))} ko).`);
      return true;
    } catch (e) {
      console.error(e);
      toast('Enregistrement impossible : ' + e.message, 'error', 7000);
      return false;
    }
  }

  async function open() {
    if (!(await confirmDiscard())) return;
    if (typeof window.showOpenFilePicker === 'function') {
      let handle;
      try { [handle] = await window.showOpenFilePicker({ types: FILE_TYPES, excludeAcceptAllOption: false }); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); return; }
      await openFile(await handle.getFile(), handle, true);
    } else {
      const input = h('input', { type: 'file', accept: PROJECT_EXT });
      input.addEventListener('change', () => input.files[0] && openFile(input.files[0], null, true));
      input.click();
    }
  }

  async function openFile(file, handle = null, confirmed = false) {
    if (!confirmed && !(await confirmDiscard())) return;
    try {
      const data = await busy(`Ouverture de ${file.name}…`, async () => decodeProject(await file.arrayBuffer()));
      // Outils du projet absents de la bibliothèque : ajoutés (même id)
      let added = 0;
      for (const t of data.tools || []) if (!tools.get(t.id)) { tools.put(t); added++; }
      if (added) toast(`${added} outil(s) du projet ajouté(s) à ta bibliothèque.`);
      const bodies = data.bodies.map((b) => ({ ...makeBody({ name: b.name, mesh: b.mesh, color: b.color }), id: b.id, visible: b.visible !== false, role: b.role || 'part' }));
      project.load({ name: file.name.replace(/\.turn$/i, '') || data.name, bodies, setup: data.setup, ops: data.ops });
      state.handle = handle; state.savedRevision = state.revision;
      refresh();
      toast(`${file.name} : ${bodies.length} corps, ${(data.ops || []).length} opération(s).`);
      if (onLoaded) onLoaded();
    } catch (e) {
      console.error(e);
      toast(`Ouverture de ${file.name} impossible : ${e.message}`, 'error', 7000);
    }
  }

  newBtn.addEventListener('click', newProject);
  openBtn.addEventListener('click', open);
  saveBtn.addEventListener('click', (e) => save(e.shiftKey));
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || document.querySelector('.modal-backdrop')) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); save(e.shiftKey); } else if (k === 'o') { e.preventDefault(); open(); }
  });
  window.addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
  refresh();
  return { openFile, save, newProject };
}
