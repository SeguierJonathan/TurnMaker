// Mise en position au tour : axe de la pièce, profil de révolution, brut, serrage dans le mandrin, zéro pièce.
//
// Repère tour : Z le long de l'axe de broche (vers la contre-pointe), face avant de la pièce finie en z = 0,
// la pièce s'étend vers z négatif (vers le mandrin). x = rayon. Le G-code est exprimé depuis le zéro pièce.
import { mergeMeshes, transformMesh, computeBounds } from '../geometry/mesh.js';
import { extractProfile, evalAt } from './lathe.js';

// ------------------------------------------------------------------ matrices (column-major 4x4)
export function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const rad = (d) => (d * Math.PI) / 180;
const snap = (v) => (Math.abs(v) < 1e-12 ? 0 : Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v);
export function rotX(d) { const c = snap(Math.cos(rad(d))), s = snap(Math.sin(rad(d))); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; }
export function rotY(d) { const c = snap(Math.cos(rad(d))), s = snap(Math.sin(rad(d))); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; }
export function trans(x, y, z) { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]; }

/** Diamètres de barres du commerce (mm). */
export const BAR_SIZES = [3, 4, 5, 6, 8, 10, 12, 14, 15, 16, 18, 20, 22, 25, 28, 30, 32, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200];

/** Axe de révolution le plus probable : celui dont la section est la plus « ronde » (deux côtés égaux). */
export function guessAxis(mesh) {
  const b = computeBounds(mesh), s = b.size;
  const score = (i, j) => Math.abs(s[i] - s[j]) / Math.max(1e-9, Math.max(s[i], s[j]));
  const c = [['z', score(0, 1)], ['x', score(1, 2)], ['y', score(0, 2)]];
  c.sort((a, b2) => a[1] - b2[1]);
  return c[0][0];
}

const cache = { key: null, value: null };

/**
 * Retourne { model (maillage, repère tour), profile:{outer, inner, rMax}, length, stock:{d, r, bore, face, gap,
 *   front, back, length, stickout, grip}, chuckZ (face avant des mors), jawProfile, originZ, checks, axis }.
 */
export function computeSetup(project, machine) {
  const bodies = project.bodies.filter((b) => b.visible);
  const key = JSON.stringify([bodies.map((b) => b.id), project.setup, machine ? [machine.id, machine.chuck, machine.swing, machine.travel] : null]);
  if (cache.key === key) return cache.value;
  const value = build(bodies, project.setup, machine);
  cache.key = key; cache.value = value;
  return value;
}

function build(bodies, S, machine) {
  const checks = [];
  if (!bodies.length) return { model: null, profile: null, checks, empty: true };
  const raw = bodies.length === 1 ? bodies[0].mesh : mergeMeshes(bodies.map((b) => b.mesh));
  const axis = S.axis === 'auto' || !S.axis ? guessAxis(raw) : S.axis;
  // l'axe choisi devient Z ; retourner = échanger l'avant et l'arrière
  let rot = axis === 'x' ? rotY(-90) : axis === 'y' ? rotX(90) : rotX(0);
  if (S.flip) rot = mul(rotY(180), rot);
  const turned = transformMesh(raw, rot);
  const tb = computeBounds(turned);
  // axe au centre de la section, face avant en z = 0
  const m = mul(trans(-tb.center[0] - (S.shift ? S.shift.x || 0 : 0), -tb.center[1] - (S.shift ? S.shift.y || 0 : 0), -tb.max[2]), rot);
  const model = transformMesh(raw, m);
  const profile = extractProfile(model, S.quality);
  if (!profile) return { model: null, profile: null, checks: [{ level: 'error', text: 'Impossible de lire le profil de la pièce.' }], empty: true };
  const L = -profile.zMin;
  const st = S.stock;
  // Brut
  let d;
  if (st.mode === 'manual') d = st.d;
  else {
    const need = 2 * (profile.rMax + Math.max(0, st.margin));
    d = st.roundBar ? (BAR_SIZES.find((v) => v >= need - 1e-6) || Math.ceil(need)) : Math.ceil(need * 10 - 1e-6) / 10;
  }
  const r = d / 2;
  const face = Math.max(0, st.face), gap = Math.max(0, st.gap);
  const grip = Math.max(1, st.grip);
  const stickout = st.stickout === null || st.stickout === undefined || st.stickout === '' ? face + L + gap + Math.max(3, st.clearance ?? 5) : +st.stickout;
  const front = face, chuckZ = front - stickout, back = chuckZ - grip;
  const stock = { d, r, bore: Math.max(0, st.bore || 0), face, gap, front, back, length: front - back, stickout, grip, mode: st.mode };
  // Mandrin (mors : rayon du brut + hauteur de mors, sur la longueur serrée ; corps derrière)
  const ch = machine ? machine.chuck : { diameter: 100, jawHeight: 12, length: 50 };
  const jawR = r + (ch.jawHeight || 12), bodyR = Math.max(jawR, ch.diameter / 2);
  const jawLen = grip;
  const jawProfile = [[chuckZ - jawLen - 300, bodyR], [chuckZ - jawLen, bodyR], [chuckZ - jawLen, jawR], [chuckZ, jawR]];
  // Vérifications
  if (st.mode === 'manual' && r < profile.rMax - 0.005) checks.push({ level: 'error', text: `Le brut (Ø ${fmt(d)}) est plus petit que la pièce (Ø ${fmt(profile.rMax * 2)}).` });
  if (stock.bore > 0 && profile.inner) {
    const minIn = Math.min(...profile.inner.filter(([, v]) => v > 0).map(([, v]) => v));
    if (stock.bore / 2 > minIn + 0.005) checks.push({ level: 'error', text: `L’alésage du tube (Ø ${fmt(stock.bore)}) est plus grand que l’alésage de la pièce.` });
  } else if (stock.bore > 0) checks.push({ level: 'error', text: 'Le brut est un tube mais la pièce est pleine.' });
  if (stickout < face + L + gap - 0.01) checks.push({ level: 'error', text: `Le brut ne sort que de ${fmt(stickout)} mm du mandrin : il faut au moins ${fmt(face + L + gap)} mm (pièce + surépaisseur + tronçonnage).` });
  if (stickout > 4 * d) checks.push({ level: 'warn', text: `Le brut sort de ${fmt(stickout)} mm pour Ø ${fmt(d)} (plus de 4 fois le diamètre) : risque de flexion et de vibrations, prévois la contre-pointe.` });
  if (machine) {
    if (d > machine.swing) checks.push({ level: 'error', text: `Le brut (Ø ${fmt(d)}) dépasse le diamètre admis par la machine (Ø ${fmt(machine.swing)}).` });
    if (stickout + 20 > machine.travel.z) checks.push({ level: 'warn', text: `Le brut sort de ${fmt(stickout)} mm : proche ou au-delà de la course Z (${fmt(machine.travel.z)} mm).` });
    if (r + 5 > machine.travel.x) checks.push({ level: 'warn', text: `Course X (${fmt(machine.travel.x)} mm au rayon) juste pour ce diamètre de brut.` });
    if (d > ch.diameter * 1.1) checks.push({ level: 'warn', text: `Brut plus grand que le mandrin (Ø ${fmt(ch.diameter)}) : mors inversés nécessaires.` });
  }
  if (!profile.hasBore && evalAt(profile.outer, 0, 'min') !== null) { /* pièce pleine */ }
  const originZ = S.originZ === 'stock' ? front : 0;
  return { model, profile, length: L, stock, chuckZ, jawProfile, jawR, originZ, checks, axis, matrix: m };
}

const fmt = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
