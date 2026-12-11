// Définition d'un tour CNC 2 axes (X radial, Z le long de l'axe de broche).
//
// Tourelle avant : l'outil est du côté de l'opérateur ; arrière : de l'autre côté de l'axe.
// X du G-code : au diamètre (G7, grblHAL / LinuxCNC en mode tour) ou au rayon (G8, FluidNC).
// Dans la vue 3D : le dessus du banc est à la hauteur 0, l'axe de broche à `centerHeight`,
// la face avant des mors en x = 0 ; l'axe Z du tour est le long de x (vers la droite).

export const CONTROLLERS = [
  { id: 'grbl', label: 'grblHAL / GRBL mode tour (USB)', short: 'grblHAL' },
  { id: 'fluidnc', label: 'FluidNC (WiFi)', short: 'FluidNC' },
  { id: 'linuxcnc', label: 'LinuxCNC (fichier seulement)', short: 'LinuxCNC' },
];

export const TOOL_CHANGES = [
  ['manual', 'Manuel (pause M0)'],
  ['m6', 'T1 M6'],
  ['turret', 'Tourelle (T0101)'],
];

export const COOLANTS = [['none', 'Aucun'], ['m7', 'Brouillard (M7)'], ['m8', 'Arrosage (M8)']];

export const PARTS = [
  { id: 'bed', label: 'Banc', moves: [] },
  { id: 'headstock', label: 'Poupée fixe', moves: [] },
  { id: 'chuck', label: 'Mandrin', moves: [] },
  { id: 'carriage', label: 'Traînard (axe Z)', moves: ['z'] },
  { id: 'cross', label: 'Chariot transversal (axe X)', moves: ['x', 'z'] },
  { id: 'tailstock', label: 'Contre-pointe', moves: [] },
];

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export function defaultMachine(name = 'Mon tour') {
  return {
    id: uid(),
    name,
    controller: 'grbl',
    turret: 'front',                       // front : tourelle avant ; rear : arrière
    diameterMode: true,                    // X au diamètre (G7)
    travel: { x: 100, z: 300 },            // course X (au rayon) et Z
    swing: 180,                            // Ø maxi admis
    centerHeight: 110,                     // hauteur d'axe au-dessus du banc
    bedLength: 550,
    chuck: { diameter: 100, length: 55, jawHeight: 14, jaws: 3 },
    spindle: { min: 100, max: 2500, dwell: 2, encoder: false, css: false, dir: 'M3' },
    coolant: 'none',
    toolChange: 'manual',
    toolChangeZ: 30,                       // position de changement d'outil : Z au-dessus de la face avant du brut
    feed: { rapid: 1500, max: 800 },       // déplacements à vide, avance maxi
    safe: 2,                               // garde autour de la matière pour les rapides
    connection: { host: '', port: 80, storage: 'sd' },
    motors: {
      x: { steps: 200, micro: 8, pitch: 2 },
      z: { steps: 200, micro: 8, pitch: 3 },
    },
    models: {},
    createdAt: new Date().toISOString(),
  };
}

export function normalizeMachine(m) {
  const d = defaultMachine(m.name || 'Tour');
  return {
    ...d, ...m,
    travel: { ...d.travel, ...(m.travel || {}) },
    chuck: { ...d.chuck, ...(m.chuck || {}) },
    spindle: { ...d.spindle, ...(m.spindle || {}) },
    feed: { ...d.feed, ...(m.feed || {}) },
    connection: { ...d.connection, ...(m.connection || {}) },
    motors: Object.fromEntries(Object.entries(d.motors).map(([k, v]) => [k, { ...v, ...((m.motors || {})[k] || {}) }])),
    models: { ...(m.models || {}) },
    id: m.id || d.id,
  };
}

export const stepsPerMm = (m, a) => { const mo = m.motors[a]; return (mo.steps * mo.micro) / mo.pitch; };
/** X du G-code au diamètre ? (FluidNC ne connaît pas G7.) */
export const usesDiameter = (m) => !!m && m.diameterMode && m.controller !== 'fluidnc';

export function machineSummary(m) {
  const c = CONTROLLERS.find((x) => x.id === m.controller);
  return `Ø ${m.swing} · Z ${m.travel.z} mm · ${m.turret === 'rear' ? 'tourelle arrière' : 'tourelle avant'} · ${c ? c.short : m.controller} · ${m.spindle.max} tr/min`;
}

export function checkMachine(m) {
  const out = [];
  const pos = (v) => typeof v === 'number' && v > 0;
  if (!m.name || !m.name.trim()) out.push({ level: 'error', text: 'Donne un nom à la machine.' });
  if (!pos(m.travel.x) || !pos(m.travel.z)) out.push({ level: 'error', text: 'Les courses X et Z doivent être positives.' });
  if (!pos(m.swing) || !pos(m.centerHeight)) out.push({ level: 'error', text: 'Le diamètre admis et la hauteur d’axe doivent être positifs.' });
  if (m.swing / 2 > m.centerHeight + 0.01) out.push({ level: 'warn', text: 'Le diamètre admis dépasse deux fois la hauteur d’axe : le brut toucherait le banc.' });
  if (!pos(m.chuck.diameter) || !pos(m.chuck.jawHeight)) out.push({ level: 'error', text: 'Mandrin : diamètre et hauteur des mors doivent être positifs.' });
  if (!pos(m.spindle.max) || m.spindle.min > m.spindle.max) out.push({ level: 'error', text: 'Broche : la vitesse maxi doit être positive et plus grande que la mini.' });
  if (!pos(m.feed.rapid) || !pos(m.feed.max)) out.push({ level: 'error', text: 'Les vitesses de déplacement doivent être positives.' });
  if (m.controller === 'fluidnc' && m.diameterMode) out.push({ level: 'warn', text: 'FluidNC ne connaît pas le mode diamètre (G7) : le X du G-code sera au rayon.' });
  if (m.controller === 'fluidnc' && m.spindle.encoder) out.push({ level: 'warn', text: 'FluidNC ne sait pas synchroniser l’axe avec la broche : pas de filetage.' });
  if (m.spindle.css && !m.spindle.encoder) out.push({ level: 'warn', text: 'La vitesse de coupe constante (G96) est utilisée seulement avec un codeur de broche.' });
  for (const a of ['x', 'z']) {
    const mo = m.motors[a];
    if (!pos(mo.steps) || !pos(mo.micro) || !pos(mo.pitch)) { out.push({ level: 'error', text: `Moteur ${a.toUpperCase()} : pas, micropas et mm par tour doivent être positifs.` }); break; }
  }
  return out;
}
