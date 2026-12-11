// Bibliothèque d'outils de tour (gardée dans le navigateur) et conditions de coupe par matière.
//
// Outil : { id, number (T), name, type, ... , vc (m/min), f (mm/tr), ap (passe maxi, mm au rayon) }
//  turn   : outil à charioter / dresser extérieur — plaquette (insert), angle de pointe insertAngle,
//           angle d'attaque kappa, rayon de bec r, arête edge
//  bore   : barre d'alésage (mêmes réglages) + minBore (Ø mini d'alésage)
//  groove : outil à gorge — largeur width, rayon de coin r, profondeur maxi depth
//  part   : outil à tronçonner — largeur width, profondeur maxi depth
//  thread : outil à fileter — angle (60°), width (largeur de plaquette), internal (intérieur)
//  drill  : foret — d, angle de pointe, fluteLen ; rpm fixe calculé depuis vc
// Point piloté : pointe théorique (outils à charioter, alésage), coin gauche (gorge, tronçonnage),
// pointe (filetage, foret).

const KEY = 'tm.tools';

export const TOOL_TYPES = [
  ['turn', 'Outil à charioter'], ['bore', 'Barre d’alésage'], ['groove', 'Outil à gorge'],
  ['part', 'Outil à tronçonner'], ['thread', 'Outil à fileter'], ['drill', 'Foret'],
];
export const toolTypeName = (t) => (TOOL_TYPES.find(([k]) => k === t) || [t, t])[1];

/** Formes de plaquettes ISO : lettre → angle de pointe. */
export const INSERTS = [
  ['C', 80, 'C — losange 80°'], ['D', 55, 'D — losange 55°'], ['V', 35, 'V — losange 35°'],
  ['T', 60, 'T — triangle 60°'], ['W', 80, 'W — trigone 80°'], ['S', 90, 'S — carré 90°'],
];

/** Matières (plaquettes carbure) : vitesse de coupe et avances conseillées. */
export const MATERIALS = [
  { id: 'acier', name: 'Acier doux (S235, C35)', vc: 180, fr: 0.2, ff: 0.08 },
  { id: 'allie', name: 'Acier allié (42CrMo4)', vc: 140, fr: 0.18, ff: 0.08 },
  { id: 'inox', name: 'Inox (304, 316)', vc: 120, fr: 0.15, ff: 0.07 },
  { id: 'fonte', name: 'Fonte', vc: 150, fr: 0.2, ff: 0.1 },
  { id: 'alu', name: 'Aluminium', vc: 300, fr: 0.2, ff: 0.08 },
  { id: 'laiton', name: 'Laiton / bronze', vc: 200, fr: 0.15, ff: 0.07 },
  { id: 'plast', name: 'Plastique (POM, PA, PEHD)', vc: 250, fr: 0.2, ff: 0.1 },
  { id: 'bois', name: 'Bois', vc: 300, fr: 0.3, ff: 0.15 },
];
/** Acier rapide (HSS) : vitesses de coupe environ 4 fois plus faibles. */
export const HSS_FACTOR = 0.25;

/** Conditions conseillées pour un outil et une matière. */
export function cuttingData(tool, mat, hss = false) {
  const k = hss ? HSS_FACTOR : 1;
  const r = (v, s) => Math.round(v / s) * s;
  switch (tool.type) {
    case 'drill': return { vc: r(mat.vc * 0.35 * (hss ? 0.8 : 1), 5), f: r(Math.max(0.02, Math.min(0.3, 0.012 * (tool.d || 6) + 0.02)) * (mat.id === 'inox' ? 0.7 : 1), 0.005), ap: 0 };
    case 'groove': case 'part': return { vc: r(mat.vc * 0.6 * k, 5), f: r(Math.max(0.02, 0.02 * (tool.width || 3)), 0.005), ap: tool.type === 'groove' ? 2 : 0 };
    case 'thread': return { vc: r(mat.vc * 0.5 * k, 5), f: 0, ap: 0.2 };
    case 'bore': return { vc: r(mat.vc * 0.8 * k, 5), f: r(mat.fr * 0.7, 0.01), ap: 0.8 };
    default: return { vc: r(mat.vc * k, 5), f: r((tool.r || 0.4) >= 0.8 ? mat.fr : mat.ff * 1.5, 0.01), ap: (tool.r || 0.4) >= 0.8 ? 1.5 : 0.8 };
  }
}

/** Tours par minute pour une vitesse de coupe et un diamètre. */
export const rpmFor = (vc, d, maxRpm = 3000, minRpm = 50) => Math.max(minRpm, Math.min(maxRpm, Math.round((vc * 1000) / (Math.PI * Math.max(0.5, d)))));

const DEFAULT_TOOLS = [
  { number: 1, name: 'Ébauche C 80° r0,8', type: 'turn', insert: 'C', insertAngle: 80, kappa: 95, r: 0.8, edge: 12, vc: 180, f: 0.2, ap: 1.5 },
  { number: 2, name: 'Finition D 55° r0,4', type: 'turn', insert: 'D', insertAngle: 55, kappa: 93, r: 0.4, edge: 11, vc: 200, f: 0.08, ap: 0.8 },
  { number: 3, name: 'Gorge 3 mm', type: 'groove', width: 3, r: 0.2, depth: 8, vc: 100, f: 0.05, ap: 2 },
  { number: 4, name: 'Tronçonner 2 mm', type: 'part', width: 2, r: 0.1, depth: 20, vc: 90, f: 0.04 },
  { number: 5, name: 'Fileter ext. 60°', type: 'thread', angle: 60, width: 6, internal: false, vc: 80, ap: 0.2 },
  { number: 6, name: 'Foret à centrer Ø3', type: 'drill', d: 3, angle: 90, fluteLen: 5, vc: 25, f: 0.04 },
  { number: 7, name: 'Foret Ø8', type: 'drill', d: 8, angle: 118, fluteLen: 60, vc: 25, f: 0.1 },
  { number: 8, name: 'Alésage D 55° r0,4', type: 'bore', insert: 'D', insertAngle: 55, kappa: 93, r: 0.4, edge: 7, minBore: 10, vc: 150, f: 0.1, ap: 0.6 },
  { number: 9, name: 'Fileter int. 60°', type: 'thread', angle: 60, width: 5, internal: true, minBore: 12, vc: 60, ap: 0.15 },
];

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function normalizeTool(t) {
  return {
    id: t.id || newId(), number: 1, name: 'Outil', type: 'turn',
    insert: 'D', insertAngle: 55, kappa: 93, r: 0.4, edge: 11, width: 3, depth: 10, angle: t.type === 'drill' ? 118 : 60,
    d: 6, fluteLen: 40, internal: false, minBore: 10, shank: 16, holderAngle: 0, vc: 150, f: 0.1, ap: 1, ...t,
  };
}

class ToolLibrary extends EventTarget {
  constructor() {
    super();
    let list = null;
    try { list = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { list = null; }
    this.list = (list && list.length ? list : DEFAULT_TOOLS).map(normalizeTool);
    if (!list) this.save();
  }
  save() { localStorage.setItem(KEY, JSON.stringify(this.list)); this.dispatchEvent(new Event('change')); }
  get(id) { return this.list.find((t) => t.id === id) || null; }
  /** Outil d'un id s'il est compatible, sinon le premier d'un type compatible. */
  resolve(id, types = null, pred = null) {
    const ok = (t) => t && (!types || types.includes(t.type)) && (!pred || pred(t));
    const t = this.get(id);
    if (ok(t)) return t;
    return this.list.find(ok) || null;
  }
  put(tool) {
    const t = normalizeTool(tool);
    const i = this.list.findIndex((x) => x.id === t.id);
    if (i >= 0) this.list[i] = t; else this.list.push(t);
    this.list.sort((a, b) => a.number - b.number);
    this.save();
    return t;
  }
  remove(id) { this.list = this.list.filter((t) => t.id !== id); this.save(); }
  nextNumber() { return this.list.reduce((m, t) => Math.max(m, t.number), 0) + 1; }
}

export const tools = new ToolLibrary();

export function toolLabel(t) {
  if (!t) return '—';
  return `T${t.number} · ${t.name}`;
}

/** Résumé des dimensions d'un outil. */
export function toolDims(t) {
  const n = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
  const a = t.type !== 'drill' && t.holderAngle ? ` · tourné de ${n(t.holderAngle)}°` : '';
  return dims(t, n) + a;
}
function dims(t, n) {
  switch (t.type) {
    case 'turn': case 'bore': return `${t.insert || ''} ${t.insertAngle}° · r${n(t.r)} · κ ${t.kappa}°${t.type === 'bore' ? ` · Ø mini ${n(t.minBore)}` : ''}`;
    case 'groove': case 'part': return `largeur ${n(t.width)} mm · profondeur ${n(t.depth)} mm`;
    case 'thread': return `${t.internal ? 'intérieur' : 'extérieur'} · ${t.angle}°`;
    case 'drill': return `Ø ${n(t.d)} · pointe ${t.angle}°`;
    default: return '';
  }
}
