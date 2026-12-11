// État du projet d'usinage, avec annuler / rétablir.
//
// bodies : corps importés [{ id, name, mesh, color, visible }] (maillages en mm, immuables)
// setup  : mise en position (orientation, brut, origine, fixations, placement sur la machine), voir cam/setup.js
// ops    : opérations d'usinage dans l'ordre, voir cam/ops.js

const PALETTE = ['#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#f7768e', '#73daca', '#ff9e64'];
let nextId = 1;
let colorIdx = 0;
export const newId = (p = 'b') => `${p}${Date.now().toString(36)}${(nextId++).toString(36)}`;

export function defaultSetup() {
  return {
    axis: 'auto',          // axe de révolution de la pièce dans son fichier : auto / x / y / z
    flip: false,           // retourner la pièce (échanger avant et arrière)
    stock: {
      mode: 'auto',        // auto : diamètre depuis la pièce ; manual : d
      margin: 1,           // auto : surépaisseur au rayon
      roundBar: true,      // auto : arrondir au diamètre de barre du commerce
      d: 40,               // manuel : diamètre
      bore: 0,             // tube : Ø intérieur (0 = barre pleine)
      face: 1,             // surépaisseur sur la face avant
      gap: 3,              // place laissée derrière la pièce pour le tronçonnage
      grip: 20,            // longueur serrée dans les mors
      stickout: null,      // longueur sortie des mors (null : auto)
      clearance: 5,        // auto : garde entre la zone de tronçonnage et les mors
    },
    originZ: 'part',       // zéro Z : face avant de la pièce finie (part) ou du brut (stock)
    quality: 'normal',     // finesse du profil : rapide / normal / fin
  };
}

export function makeBody({ name, mesh, color }) {
  return { id: newId('b'), name, mesh, color: color || PALETTE[colorIdx++ % PALETTE.length], visible: true };
}

class Project extends EventTarget {
  constructor() {
    super();
    this.reset();
  }

  reset() {
    this.name = 'Sans titre';
    this.bodies = [];
    this.setup = defaultSetup();
    this.ops = [];
    this.selectedOp = null;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
  }

  emit(detail = {}) { this.dispatchEvent(new CustomEvent('change', { detail })); }

  load({ name, bodies, setup, ops }) {
    this.reset();
    this.name = name || 'Sans titre';
    this.bodies = bodies || [];
    this.setup = { ...defaultSetup(), ...(setup || {}), stock: { ...defaultSetup().stock, ...((setup || {}).stock || {}) } };
    this.ops = ops || [];
    this.selectedOp = this.ops[0] ? this.ops[0].id : null;
    this.emit({ load: true });
  }

  snapshot() {
    return { bodies: this.bodies.map((b) => ({ ...b })), setup: structuredClone(this.setup), ops: structuredClone(this.ops), selectedOp: this.selectedOp };
  }

  /** Modification annulable. key : plusieurs saisies rapides du même champ = une seule étape. */
  commit(label, mutate, key = null) {
    const last = this.undoStack[this.undoStack.length - 1];
    const now = Date.now();
    if (!(key && last && last.key === key && now - last.time < 1500)) {
      this.undoStack.push({ label, key, time: now, ...this.snapshot() });
      if (this.undoStack.length > 60) this.undoStack.shift();
    } else last.time = now;
    this.redoStack = [];
    mutate();
    this.dirty = true;
    this.emit({ label });
  }

  undo() { return this.swap(this.undoStack, this.redoStack, 'undo'); }
  redo() { return this.swap(this.redoStack, this.undoStack, 'redo'); }
  swap(from, to, kind) {
    const s = from.pop();
    if (!s) return null;
    to.push({ label: s.label, ...this.snapshot() });
    this.bodies = s.bodies; this.setup = s.setup; this.ops = s.ops; this.selectedOp = s.selectedOp;
    this.dirty = true;
    this.emit({ label: s.label, [kind]: true });
    return s.label;
  }

  // ---------------------------------------------------------------- corps
  addBodies(list, label = 'Import') { this.commit(label, () => { this.bodies = [...this.bodies, ...list]; }); }
  removeBody(id) { this.commit('Supprimer le corps', () => { this.bodies = this.bodies.filter((b) => b.id !== id); }); }
  updateBody(id, patch, label = 'Modifier le corps') {
    this.commit(label, () => { this.bodies = this.bodies.map((b) => (b.id === id ? { ...b, ...patch } : b)); });
  }

  // ---------------------------------------------------------------- mise en position
  updateSetup(mutator, label = 'Mise en position', key = null) {
    this.commit(label, () => { const s = structuredClone(this.setup); mutator(s); this.setup = s; }, key);
  }

  // ---------------------------------------------------------------- opérations
  op(id) { return this.ops.find((o) => o.id === id) || null; }
  addOp(op) {
    // une opération ajoutée passe avant le tronçonnage final (la pièce est encore tenue)
    this.commit('Nouvelle opération', () => {
      const i = op.type !== 'part' && this.ops.length && this.ops[this.ops.length - 1].type === 'part' ? this.ops.length - 1 : this.ops.length;
      this.ops = [...this.ops.slice(0, i), op, ...this.ops.slice(i)]; this.selectedOp = op.id;
    });
  }
  updateOp(id, mutator, label = 'Modifier l’opération', key = null) {
    this.commit(label, () => {
      this.ops = this.ops.map((o) => { if (o.id !== id) return o; const c = structuredClone(o); mutator(c); return c; });
    }, key ? `${id}:${key}` : null);
  }
  removeOp(id) {
    this.commit('Supprimer l’opération', () => {
      const i = this.ops.findIndex((o) => o.id === id);
      this.ops = this.ops.filter((o) => o.id !== id);
      if (this.selectedOp === id) this.selectedOp = (this.ops[Math.min(i, this.ops.length - 1)] || {}).id || null;
    });
  }
  moveOp(id, d) {
    this.commit('Réordonner', () => {
      const list = [...this.ops];
      const i = list.findIndex((o) => o.id === id), j = i + d;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      this.ops = list;
    });
  }
  duplicateOp(id) {
    const o = this.op(id);
    if (!o) return;
    const c = { ...structuredClone(o), id: newId('o'), name: o.name + ' (copie)' };
    this.commit('Dupliquer l’opération', () => {
      const i = this.ops.findIndex((x) => x.id === id);
      this.ops = [...this.ops.slice(0, i + 1), c, ...this.ops.slice(i + 1)];
      this.selectedOp = c.id;
    });
  }
  selectOp(id) { this.selectedOp = id; this.emit({ select: true }); }
}

export const project = new Project();
