// Paramètres du logiciel (affichage…), gardés dans le navigateur.
const KEY = 'tm.settings';
const DEFAULTS = {
  floorGrid: true,        // grille au sol des vues 3D
  tableRuler: true,       // graduations sur le plateau de la machine
  rulerOrigin: 'machine', // 'machine' : cotes machine (X, distance au chariot gauche) | 'table' : coin avant gauche
};

class Settings extends EventTarget {
  constructor() {
    super();
    let s = {};
    try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* valeurs par défaut */ }
    this.values = { ...DEFAULTS, ...s };
  }
  get(k) { return this.values[k]; }
  set(k, v) {
    if (this.values[k] === v) return;
    this.values[k] = v;
    localStorage.setItem(KEY, JSON.stringify(this.values));
    this.dispatchEvent(new CustomEvent('change', { detail: { key: k, value: v } }));
  }
}
export const settings = new Settings();
