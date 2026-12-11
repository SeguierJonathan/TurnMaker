// Vue 3D commune des pages : le tour (MachineModel) et un groupe de contenu dans le repère tour.
import * as THREE from 'three';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { defaultMachine } from '../machine/machine.js';
import { MachineModel, disposeTree } from '../machine/machineModel.js';

export function createLatheView(el) {
  const viewer = new Viewer(el);
  const content = new THREE.Group();     // objets dans le repère tour (pièce, brut, trajets…)
  let model = null, sig = null, showMachine = true, work = null, tool = null, pose = null;
  const fallback = defaultMachine('Tour');

  async function sync() {
    const m = machines.current || fallback;
    const s = JSON.stringify(m);
    if (s !== sig) {
      if (model) { model.lathe.remove(content); viewer.scene.remove(model.root); model.dispose(); }
      model = new MachineModel(structuredClone(m));
      sig = s;
      model.lathe.add(content);
      viewer.scene.add(model.root);
      if (work) model.setWork(work);
      await model.ready;
      if (tool !== undefined) model.setTool(tool);
      if (pose) model.setPose(pose);
    }
    model.setVisible(showMachine);
    return model;
  }

  const api = {
    viewer, content,
    get model() { return model; },
    sync,
    setWork(w) { work = w; if (model) model.setWork(w); },
    setTool(t) { tool = t; if (model) model.setTool(t); },
    setPose(p) { pose = { ...(pose || {}), ...p }; if (model) model.setPose(pose); },
    showTool(on) { if (model) model.toolNode.visible = on; },
    setShowMachine(on) { showMachine = on; if (model) model.setVisible(on); },
    /** Boîte englobante (vue) du contenu, avec une marge. */
    contentBounds(pad = 0.3) {
      const b = new THREE.Box3();
      content.updateWorldMatrix(true, true);
      for (const c of content.children) if (c.visible) b.expandByObject(c);
      if (b.isEmpty()) return null;
      const size = b.getSize(new THREE.Vector3()), p = Math.max(10, Math.max(size.x, size.y, size.z) * pad);
      b.expandByScalar(p);
      return { min: b.min.toArray(), max: b.max.toArray(), size: b.getSize(new THREE.Vector3()).toArray(), center: b.getCenter(new THREE.Vector3()).toArray() };
    },
    setView(name, target = null) {
      const t = target || api.contentBounds() || (model ? model.bounds() : null);
      if (!t) return;
      // vue iso du tour : plus haute, pour voir la pièce par-dessus le chariot
      viewer.setView(name === 'iso' && model && showMachine ? 'isoh' : name, t, model && showMachine ? model.bounds() : t);
    },
    clearContent() { for (const c of [...content.children]) { content.remove(c); disposeTree(c); } },
  };
  machines.addEventListener('change', () => { if (el.offsetParent) sync(); });
  return api;
}
