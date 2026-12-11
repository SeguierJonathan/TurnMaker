// Liste des machines enregistrées (IndexedDB) et machine active (mémorisée).
import { db, uid } from '../core/db.js';
import { normalizeMachine } from './machine.js';

const CURRENT_KEY = 'tm.machine';

class MachineStore extends EventTarget {
  constructor() {
    super();
    this.machines = [];
    this.currentId = localStorage.getItem(CURRENT_KEY);
    this.meshCache = new Map();
    this.ready = this.load();
  }

  async load() {
    try {
      this.machines = (await db.getAll('machines')).map(normalizeMachine);
    } catch (e) {
      console.error(e);
      this.machines = [];
      this.error = 'Le stockage du navigateur est indisponible : les machines ne pourront pas être enregistrées.';
    }
    this.machines.sort((a, b) => a.name.localeCompare(b.name));
    if (!this.get(this.currentId)) this.currentId = this.machines[0] ? this.machines[0].id : null;
    this.emit();
  }

  emit() { this.dispatchEvent(new Event('change')); }
  get(id) { return this.machines.find((m) => m.id === id) || null; }
  get current() { return this.get(this.currentId); }

  setCurrent(id) {
    this.currentId = id;
    if (id) localStorage.setItem(CURRENT_KEY, id); else localStorage.removeItem(CURRENT_KEY);
    this.emit();
  }

  async save(machine) {
    const m = normalizeMachine({ ...machine, updatedAt: new Date().toISOString() });
    await db.put('machines', m);
    const i = this.machines.findIndex((x) => x.id === m.id);
    if (i >= 0) this.machines[i] = m; else this.machines.push(m);
    this.machines.sort((a, b) => a.name.localeCompare(b.name));
    if (!this.currentId) this.setCurrent(m.id); else this.emit();
    return m;
  }

  async remove(id) {
    const m = this.get(id);
    if (!m) return;
    await db.delete('machines', id);
    for (const ref of Object.values(m.models)) if (ref && ref.meshId && !this.meshUsedElsewhere(ref.meshId, id)) await db.delete('meshes', ref.meshId);
    this.machines = this.machines.filter((x) => x.id !== id);
    if (this.currentId === id) this.setCurrent(this.machines[0] ? this.machines[0].id : null); else this.emit();
  }

  meshUsedElsewhere(meshId, exceptMachineId) {
    return this.machines.some((m) => m.id !== exceptMachineId && Object.values(m.models).some((r) => r && r.meshId === meshId));
  }

  async duplicate(id) {
    const m = this.get(id);
    if (!m) return null;
    return this.save({ ...structuredClone(m), id: uid(), name: m.name + ' (copie)', createdAt: new Date().toISOString() });
  }

  // ---------------------------------------------------------------- fichiers 3D des parties
  async putMesh(mesh) {
    const rec = { id: uid(), positions: mesh.positions, indices: mesh.indices };
    await db.put('meshes', rec);
    this.meshCache.set(rec.id, rec);
    return rec.id;
  }

  async getMesh(id) {
    if (!id) return null;
    if (!this.meshCache.has(id)) this.meshCache.set(id, (await db.get('meshes', id)) || null);
    return this.meshCache.get(id);
  }

  // ---------------------------------------------------------------- export / import (.fmmachine)
  async exportMachine(id) {
    const m = this.get(id);
    const meshes = {};
    for (const ref of Object.values(m.models)) {
      if (!ref || !ref.meshId) continue;
      const rec = await this.getMesh(ref.meshId);
      if (rec) meshes[ref.meshId] = { positions: toB64(rec.positions), indices: toB64(rec.indices) };
    }
    const json = JSON.stringify({ format: 'turnmaker-machine', version: 1, machine: m, meshes });
    return new Blob([json], { type: 'application/json' });
  }

  async importMachine(text) {
    const data = JSON.parse(text);
    if (data.format !== 'turnmaker-machine' || !data.machine) throw new Error('Ce fichier n\'est pas une machine TurnMaker.');
    const m = normalizeMachine(data.machine);
    m.id = uid();
    const models = {};
    for (const [part, ref] of Object.entries(m.models)) {
      const src = ref && data.meshes && data.meshes[ref.meshId];
      if (!src) continue;
      const meshId = await this.putMesh({ positions: new Float32Array(fromB64(src.positions)), indices: new Uint32Array(fromB64(src.indices)) });
      models[part] = { ...ref, meshId };
    }
    m.models = models;
    if (this.machines.some((x) => x.name === m.name)) m.name += ' (importée)';
    return this.save(m);
  }
}

function toB64(arr) {
  const b = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export const machines = new MachineStore();
