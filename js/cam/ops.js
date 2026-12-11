// Opérations de tournage : dressage, chariotage (ébauche / finition, extérieur / intérieur), perçage,
// gorges, filetage, tronçonnage. Trajets du point piloté dans le repère tour : { t, z, x (rayon) }.
// t : 'r' rapide, 'f' avance, 'p' avance réduite (plongée), 't' filetage synchronisé (G33).
import { toolGeometry, widenEnv, createDrop, followCurve, bisect, materialsFor, evalAt } from './lathe.js';
import { rpmFor } from './tools.js';
import { maxOut, frontOf, holeRadius, holeDepth } from './columns.js';
import { newId } from '../core/project.js';

export const OP_TYPES = [
  { id: 'face', name: 'Dressage', tools: ['turn'], hint: 'Met la face avant à la cote : passes de l’extérieur vers le centre.' },
  { id: 'rough', name: 'Chariotage ébauche', tools: ['turn', 'bore'], hint: 'Enlève la matière en passes le long de l’axe, en laissant une surépaisseur pour la finition. Suit le profil entre deux passes.' },
  { id: 'finish', name: 'Chariotage finition', tools: ['turn', 'bore'], hint: 'Une passe qui suit exactement le profil de la pièce. Les zones que la plaquette ne peut pas atteindre sont laissées (gorges).' },
  { id: 'drill', name: 'Perçage', tools: ['drill'], hint: 'Foret au centre, avec débourrage. Profondeur automatique d’après l’alésage de la pièce.' },
  { id: 'groove', name: 'Gorges', tools: ['groove', 'part'], hint: 'Plongées avec l’outil à gorge là où il reste de la matière dans la zone, puis passe de finition au profil.' },
  { id: 'thread', name: 'Filetage', tools: ['thread'], hint: 'Filetage au tour en plusieurs passes synchronisées (G33). Demande une broche avec codeur.' },
  { id: 'part', name: 'Tronçonnage', tools: ['part', 'groove'], hint: 'Sépare la pièce de la barre, derrière la face arrière.' },
];
export const opType = (id) => OP_TYPES.find((t) => t.id === id) || OP_TYPES[0];

/** Filetages métriques ISO à pas gros : [diamètre, pas]. */
export const METRIC_THREADS = [[3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [14, 2], [16, 2], [18, 2.5], [20, 2.5], [22, 2.5], [24, 3], [27, 3], [30, 3.5], [36, 4]];

export function defaultOp(type, toolId = null, extra = {}) {
  const base = { id: newId('o'), type, name: opType(type).name, enabled: true, toolId, vc: null, f: null, ap: null };
  switch (type) {
    case 'face': return { ...base, zTo: 0, allowZ: 0, ...extra };
    case 'rough': return { ...base, side: 'ext', allowX: 0.3, allowZ: 0.1, zEnd: null, pockets: true, ...extra, name: extra.side === 'int' ? 'Alésage ébauche' : 'Chariotage ébauche' };
    case 'finish': return { ...base, side: 'ext', allowX: 0, allowZ: 0, zEnd: null, face: false, ...extra, name: extra.side === 'int' ? 'Alésage finition' : 'Chariotage finition' };
    case 'drill': return { ...base, depth: null, peck: 5, chipBreak: false, ...extra };
    case 'groove': return { ...base, zFrom: 0, zTo: null, allowX: 0.1, allowZ: 0.05, peck: 0, finish: true, ...extra };
    case 'thread': return { ...base, side: 'ext', pitch: 1.5, diameter: null, zFrom: 0, length: 15, depth: null, first: null, minCut: 0.05, springs: 1, infeed: 'flank', runIn: null, ...extra, name: extra.side === 'int' ? 'Filetage intérieur' : 'Filetage' };
    case 'part': return { ...base, z: null, peck: 0, slow: 1.5, ...extra };
    default: return base;
  }
}

/** Conditions de coupe d'une opération (vide = valeurs de l'outil). */
export function opValues(op, tool, machine) {
  const vc = op.vc ?? tool.vc, f = op.f ?? tool.f, ap = op.ap ?? tool.ap;
  const sp = machine ? machine.spindle : { min: 50, max: 3000 };
  return { vc, f, ap: Math.max(0.05, ap || 1), maxRpm: sp.max, minRpm: sp.min, css: !!(machine && machine.spindle.css && machine.spindle.encoder && machine.controller !== 'fluidnc' && op.type !== 'drill' && op.type !== 'thread') };
}

/** Filtre des outils compatibles (côté intérieur / extérieur compris). */
export function toolFilter(op) {
  if (op.type === 'thread') return (t) => !!t.internal === (op.side === 'int');
  if (op.type === 'rough' || op.type === 'finish') return (t) => (op.side === 'int' ? t.type === 'bore' : t.type === 'turn');
  return null;
}

class Out {
  constructor() { this.moves = []; }
  add(t, z, x) {
    const l = this.moves[this.moves.length - 1];
    if (l && Math.abs(l.z - z) < 1e-6 && Math.abs(l.x - x) < 1e-6) return;
    this.moves.push({ t, z, x });
  }
  get last() { return this.moves[this.moves.length - 1]; }
}

/**
 * Génère une opération. ctx : { setup, state (matière avant l'opération), safe, machine }.
 * Retourne { moves, notes, rpm (tr/min de référence), diameter, thread? }.
 */
export function generateOp(op, tool, ctx, v) {
  const notes = [];
  const g = toolGeometry(tool);
  const gen = { face: genFace, rough: genTurn, finish: genTurn, drill: genDrill, groove: genGroove, thread: genThread, part: genPart }[op.type];
  const r = gen(op, tool, ctx, v, g, notes);
  r.notes = notes;
  r.rpm = rpmFor(v.vc, r.diameter || 10, v.maxRpm, v.minRpm);
  if (r.rpmLimit && r.rpm > r.rpmLimit) {
    notes.push({ level: 'warn', text: `Rotation limitée à ${r.rpmLimit} tr/min : l’axe Z doit avancer de ${fmt(r.pitch)} mm à chaque tour.` });
    r.rpm = r.rpmLimit;
  }
  return r;
}

// ------------------------------------------------------------------ dressage
function genFace(op, tool, ctx, v, g, notes) {
  const { setup, state, safe } = ctx, S = setup.stock;
  const out = new Out();
  const top = maxOut(state, -1e9, 1e9);
  const zFront = frontOf(state);
  const zTo = (op.zTo ?? 0) + (op.allowZ || 0);
  const clearX = top + safe;
  if (zFront <= zTo + 1e-4) { notes.push({ level: 'ok', text: 'Face déjà à la cote : rien à dresser.' }); return { moves: [], diameter: S.d }; }
  if (zTo < -1e-6) notes.push({ level: 'warn', text: 'Dressage plus loin que la face avant de la pièce.' });
  const n = Math.max(1, Math.ceil((zFront - zTo) / v.ap - 1e-6));
  const drop = createDrop(materialsFor(setup, 'ext'), g.env);
  const xEnd = -(g.r || 0) - 0.2;
  out.add('r', zFront + safe, clearX);
  let blocked = false;
  for (let k = 1; k <= n; k++) {
    const z = zFront - (zFront - zTo) * k / n;
    const stop = Math.max(xEnd, finite(drop(z), xEnd));
    if (stop > xEnd + 0.01) blocked = true;
    out.add('r', z, clearX);
    out.add('r', z, top + 0.5);
    out.add('f', z, stop);
    out.add('f', z + 0.5, stop + 0.5);
    out.add('r', z + 0.5, clearX);
  }
  if (blocked) notes.push({ level: 'warn', text: 'La forme de l’outil l’empêche de dresser jusqu’au centre (il toucherait la pièce) : prends un outil avec un angle d’attaque de 90° ou plus.' });
  notes.push({ level: 'ok', text: `${n} passe(s) de ${fmt((zFront - zTo) / n)} mm.` });
  return { moves: out.moves, diameter: S.d };
}

// ------------------------------------------------------------------ chariotage (ébauche / finition)
function genTurn(op, tool, ctx, v, g, notes) {
  const { setup, state, safe } = ctx;
  const int = op.side === 'int';
  const out = new Out();
  const s = int ? -1 : 1;                       // miroir pour l'intérieur
  const L = setup.length, gap = setup.stock.gap;
  if (int && !setup.profile.inner) { notes.push({ level: 'error', text: 'La pièce n’a pas d’alésage.' }); return { moves: [], diameter: 10 }; }
  const zFront = frontOf(state);
  const zStart = zFront + safe;
  let zEnd = op.zEnd ?? (-L - gap / 2);
  if (!int && zEnd < setup.chuckZ + 1) { zEnd = setup.chuckZ + 1; notes.push({ level: 'warn', text: 'Fin de passe ramenée devant les mors du mandrin.' }); }
  const rough = op.type === 'rough';
  const env = widenEnv(g.env, Math.max(0, op.allowZ || 0), Math.max(0, op.allowX || 0));
  const drop = createDrop(materialsFor(setup, int ? 'int' : 'ext'), env);
  // Intérieur : le trou existant (perçage, tube) borne la zone utile
  let hole = 0;
  if (int) {
    hole = holeRadius(state, zFront);
    if (hole <= 0.01) { notes.push({ level: 'error', text: 'Pas de trou pour passer la barre d’alésage : ajoute un perçage avant.' }); return { moves: [], diameter: 10 }; }
    if (tool.minBore && 2 * hole < tool.minBore - 0.01) notes.push({ level: 'warn', text: `Le trou (Ø ${fmt(2 * hole)}) est plus petit que le Ø mini de la barre (${fmt(tool.minBore)}).` });
    if (op.zEnd == null) {
      // fond de l'alésage de la pièce (ou à travers)
      const inner = setup.profile.inner;
      let zb = 0;
      for (const [z, r] of inner) if (r > 1e-3) { zb = z; break; }
      zEnd = zb <= -L + 1e-3 ? -L - gap / 2 : zb;
    }
    const depth = holeDepth(state, hole * 0.98);
    if (depth > zEnd + 1e-3 && depth - zEnd > 3) notes.push({ level: 'warn', text: `Le trou percé ne descend qu’à Z ${fmt(depth)} : la barre devra attaquer la matière en bout jusqu’à Z ${fmt(zEnd)}.` });
  }
  const clearX = int ? -Math.max(0, hole - Math.max(0.3, Math.min(1, hole * 0.2))) : maxOut(state, zEnd, zStart) + safe;
  const step = Math.max(0.05, Math.min(0.2, (zStart - zEnd) / 1500));
  const floorX = int ? -Infinity : -(g.r || 0) - 0.05;
  const add = (t, z, x) => out.add(t, z, s * x);
  const retract = (z, x) => { const zz = Math.min(z + 0.5, zStart); add('f', zz, x + 0.5); add('r', zz, clearX); };

  if (op.type === 'finish') {
    const x0 = op.face && !int ? floorX : finite(drop(-1e-3), 0);
    const f = (z) => Math.max(op.face && !int ? floorX : -Infinity, finite(drop(z), x0));
    const path = followCurve(f, zStart, zEnd, 0.002, step);
    add('r', zStart, clearX);
    add('r', zStart, path[0][1]);
    for (const [z, x] of path) add('f', z, x);
    const [ze, xe] = path[path.length - 1];
    retract(ze, xe);
    const dmax = 2 * Math.max(...path.map((p) => Math.abs(p[1])));
    return { moves: out.moves, diameter: Math.max(1, dmax) };
  }

  // Ébauche : niveaux de passes
  const Rs = int ? -hole : maxOut(state, zEnd, zFront);
  const n0 = Math.max(2, Math.ceil((zStart - zEnd) / step));
  const zs = new Float64Array(n0 + 1), d = new Float64Array(n0 + 1);
  let bottom = Infinity;
  for (let i = 0; i <= n0; i++) { zs[i] = zStart - (zStart - zEnd) * i / n0; d[i] = drop(zs[i]); if (isFinite(d[i]) && d[i] < bottom) bottom = d[i]; }
  if (!isFinite(bottom)) bottom = floorX;
  bottom = Math.max(bottom, floorX);
  if (bottom >= Rs - 1e-3) { notes.push({ level: 'ok', text: 'Rien à ébaucher : le brut est déjà à la cote.' }); return { moves: [], diameter: 2 * Math.abs(Rs) }; }
  const n = Math.max(1, Math.ceil((Rs - bottom) / v.ap - 1e-6));
  const levels = Array.from({ length: n }, (_, k) => Rs - (Rs - bottom) * (k + 1) / n);
  const dv = (i) => finite(d[i], -Infinity);
  add('r', zStart, clearX);
  let passes = 0;
  for (let k = 0; k < n; k++) {
    const xk = levels[k], xp = k ? levels[k - 1] : Rs + 1e-3;
    const fk = (z) => Math.max(xk, finite(drop(z), -Infinity));
    let i = 0;
    while (i <= n0) {
      // tronçon où l'outil peut descendre sous le niveau précédent
      while (i <= n0 && !(dv(i) <= xp)) i++;
      if (i > n0) break;
      const open = i === 0;
      if (!open && !op.pockets) break;
      let j = i;
      while (j < n0 && dv(j + 1) <= xp) j++;
      const zr = open ? zs[0] : bisect((z) => !(finite(drop(z), -Infinity) <= xp), zs[i - 1], zs[i], 30);
      const zl = j >= n0 ? zs[n0] : bisect((z) => finite(drop(z), -Infinity) <= xp, zs[j], zs[j + 1], 30);
      if (zr - zl > 0.05) {
        const path = followCurve(fk, zr, zl, 0.003, step);
        add('r', zr, clearX);
        if (open) add('r', zr, path[0][1]);
        else { add('r', zr, Math.min(clearX, xp + 0.5)); add('f', zr, path[0][1]); }
        for (const [z, x] of path) add('f', z, x);
        const [ze, xe] = path[path.length - 1];
        retract(ze, xe);
        passes++;
      }
      i = j + 1;
    }
  }
  if (!passes) notes.push({ level: 'ok', text: 'Rien à ébaucher.' });
  else notes.push({ level: 'ok', text: `${n} niveau(x) de ${fmt((Rs - bottom) / n)} mm au rayon, ${passes} passe(s).` });
  return { moves: out.moves, diameter: 2 * Math.max(Math.abs(Rs), Math.abs(bottom)) };
}

// ------------------------------------------------------------------ perçage
function genDrill(op, tool, ctx, v, g, notes) {
  const { setup, state, safe } = ctx;
  const out = new Out();
  const zFront = frontOf(state);
  const top = maxOut(state, -1e9, 1e9);
  let zTip;
  if (op.depth != null && op.depth !== '') zTip = zFront - Math.abs(op.depth);
  else {
    const drop = createDrop(materialsFor(setup, 'int'), g.env);
    if (drop(zFront - 0.05) > 1e-4) {
      notes.push({ level: setup.profile.inner ? 'error' : 'warn', text: setup.profile.inner ? `Foret Ø ${fmt(g.d)} : trop gros pour l’alésage de la pièce.` : 'La pièce n’a pas d’alésage : indique une profondeur (pointage).' });
      return { moves: [], diameter: g.d };
    }
    // pointe la plus profonde atteignable sans toucher la pièce, depuis l'avant
    let z = zFront - 0.05;
    const zMin = setup.chuckZ + 2, stepZ = 0.5;
    while (z - stepZ > zMin && drop(z - stepZ) <= 1e-4) z -= stepZ;
    zTip = z - stepZ > zMin ? bisect((zz) => drop(zz) <= 1e-4, z, z - stepZ, 30) : zMin;
  }
  if (zTip < setup.chuckZ + 1) notes.push({ level: 'error', text: 'Le perçage descend dans les mors du mandrin.' });
  if (zFront - zTip > tool.fluteLen) notes.push({ level: 'warn', text: `Perçage de ${fmt(zFront - zTip)} mm, plus long que la partie coupante du foret (${fmt(tool.fluteLen)} mm).` });
  const zClear = zFront + safe;
  out.add('r', zClear, top + safe);
  out.add('r', zClear, 0);
  const peck = op.peck > 0 ? op.peck : Infinity;
  let z = zFront;
  out.add('r', zFront + 0.5, 0);
  while (z > zTip + 1e-6) {
    const zn = Math.max(zTip, z - peck);
    out.add('f', zn, 0);
    z = zn;
    if (z > zTip + 1e-6) {
      if (op.chipBreak) out.add('r', z + 0.5, 0);
      else { out.add('r', zClear, 0); out.add('r', z + 0.3, 0); }
    }
  }
  out.add('r', zClear, 0);
  out.add('r', zClear, top + safe);
  notes.push({ level: 'ok', text: `Pointe à Z ${fmt(zTip)} (${fmt(zFront - zTip)} mm de profondeur).` });
  return { moves: out.moves, diameter: g.d };
}

// ------------------------------------------------------------------ gorges
function genGroove(op, tool, ctx, v, g, notes) {
  const { setup, state, safe } = ctx;
  const out = new Out();
  const w = g.width;
  const L = setup.length;
  const zFrom = op.zFrom ?? 0, zTo = op.zTo ?? -L;
  const sHi = zFrom - w, sLo = Math.max(zTo, setup.chuckZ + 1);
  if (sHi < sLo) { notes.push({ level: 'error', text: 'Zone plus étroite que l’outil.' }); return { moves: [], diameter: setup.stock.d }; }
  const mats = materialsFor(setup, 'ext');
  const dropG = createDrop(mats, widenEnv(g.env, Math.max(0, op.allowZ || 0), Math.max(0, op.allowX || 0)));
  const dropF = createDrop(mats, g.env);
  const top = (s) => maxOut(state, s, s + w);
  const stepS = Math.min(0.1, w / 8);
  const ns = Math.max(1, Math.ceil((sHi - sLo) / stepS));
  const useful = [];
  for (let i = 0; i <= ns; i++) {
    const sp = sHi - (sHi - sLo) * i / ns;
    useful.push([sp, top(sp) - finite(dropG(sp), -1e9) > 0.05]);
  }
  const runs = [];
  for (let i = 0; i < useful.length; i++) {
    if (!useful[i][1]) continue;
    let j = i;
    while (j + 1 < useful.length && useful[j + 1][1]) j++;
    runs.push([useful[i][0], useful[j][0]]);
    i = j;
  }
  if (!runs.length) { notes.push({ level: 'ok', text: 'Rien à usiner dans la zone avec cet outil.' }); return { moves: [], diameter: setup.stock.d }; }
  const clearX = maxOut(state, -1e9, 1e9) + safe;
  let deep = 0, plunges = 0;
  out.add('r', frontOf(state) + safe, clearX);
  for (const [sr, sl] of runs) {
    const xTop = maxOut(state, sl, sr + w) + 0.5;
    const nP = Math.max(1, Math.ceil((sr - sl) / (0.8 * w)));
    for (let k = 0; k <= nP; k++) {
      if (k > 0 && sr - sl < 1e-3) break;
      const sp = sr - (sr - sl) * k / nP;
      const bottom = finite(dropG(sp), xTop);
      if (bottom >= xTop - 1e-3) continue;
      deep = Math.max(deep, top(sp) - bottom);
      out.add('r', sp, clearX); out.add('r', sp, xTop);
      const peck = op.peck > 0 ? op.peck : Infinity;
      let x = xTop;
      while (x > bottom + 1e-6) {
        x = Math.max(bottom, x - peck);
        out.add('p', sp, x);
        if (x > bottom + 1e-6) out.add('r', sp, x + 0.3);
      }
      out.add('r', sp, xTop);
      plunges++;
    }
    if (op.finish) {
      const f = (z) => Math.min(xTop, finite(dropF(z), xTop));
      // la finition va jusqu'aux flancs (les plongées en restent à la surépaisseur + le pas de recherche)
      const ext = Math.max(0, op.allowZ || 0) + 2 * stepS;
      const fr = Math.min(sHi, sr + ext), fl = Math.max(sLo, sl - ext);
      const path = followCurve(f, fr, fl, 0.002, Math.min(0.1, w / 4));
      out.add('r', fr, xTop);
      for (const [z, x] of path) out.add('f', z, x);
      out.add('f', path[path.length - 1][0], xTop);
    }
    out.add('r', out.last.z, clearX);
  }
  if (deep > tool.depth + 0.01) notes.push({ level: 'error', text: `Gorge de ${fmt(deep)} mm de profondeur : plus que l’outil ne permet (${fmt(tool.depth)} mm).` });
  notes.push({ level: 'ok', text: `${plunges} plongée(s)${op.finish ? ' + finition' : ''}.` });
  return { moves: out.moves, diameter: setup.stock.d };
}

// ------------------------------------------------------------------ filetage
function genThread(op, tool, ctx, v, g, notes) {
  const { setup, state, safe, machine } = ctx;
  const out = new Out();
  const int = op.side === 'int';
  const p = Math.max(0.1, op.pitch || 1.5);
  const zFrom = op.zFrom ?? 0, zTo = zFrom - Math.max(0.5, op.length || 10);
  if (!!tool.internal !== int) notes.push({ level: 'error', text: `Outil à fileter ${tool.internal ? 'intérieur' : 'extérieur'} pour un filetage ${int ? 'intérieur' : 'extérieur'}.` });
  if (machine && machine.controller === 'fluidnc') notes.push({ level: 'error', text: 'FluidNC ne sait pas fileter (pas de G33) : utilise grblHAL ou LinuxCNC.' });
  else if (machine && !machine.spindle.encoder) notes.push({ level: 'error', text: 'Le filetage demande une broche avec codeur (G33) : coche « Codeur de broche » dans la page Machine.' });
  const depth = op.depth ?? (int ? 0.5413 : 0.6134) * p;
  let rRef; // extérieur : rayon du sommet (Ø nominal) ; intérieur : rayon de l'alésage (Ø du noyau de l'écrou)
  if (op.diameter) rRef = int ? op.diameter / 2 - depth : op.diameter / 2;
  else if (int) {
    rRef = Infinity;
    for (const [z, r] of setup.profile.inner || []) if (z <= zFrom + 1e-6 && z >= zTo - 1e-6 && r > 0) rRef = Math.min(rRef, r);
    if (!isFinite(rRef)) { notes.push({ level: 'error', text: 'Pas d’alésage dans la zone à fileter.' }); return { moves: [], diameter: 10 }; }
  } else {
    rRef = 0;
    for (let z = zFrom; z >= zTo; z -= 0.2) rRef = Math.max(rRef, evalAt(setup.profile.outer, z, 'max') || 0);
  }
  if (int && tool.minBore && 2 * rRef < tool.minBore - 0.01) notes.push({ level: 'error', text: `Alésage Ø ${fmt(2 * rRef)} trop petit pour l’outil (Ø mini ${fmt(tool.minBore)}).` });
  // passes dégressives (section de copeau à peu près constante)
  const nTarget = Math.max(4, Math.min(20, Math.round(4 + 3.2 * p)));
  const first = Math.min(depth, op.first ?? depth / Math.sqrt(nTarget));
  const passes = [];
  for (let i = 1; i < 200; i++) {
    let di = first * Math.sqrt(i);
    if (passes.length && di - passes[passes.length - 1] < (op.minCut || 0.05)) di = passes[passes.length - 1] + (op.minCut || 0.05);
    if (di >= depth - 1e-6) { passes.push(depth); break; }
    passes.push(di);
  }
  for (let i = 0; i < (op.springs || 0); i++) passes.push(depth);
  const runIn = op.runIn ?? Math.max(3, 2 * p);
  const zs = zFrom + runIn;
  const half = (((tool.angle || 60) / 2) - 0.5) * Math.PI / 180;
  const clear = int ? Math.max(0, rRef - 0.5) : rRef + Math.max(1, safe);
  const sgn = int ? 1 : -1;
  const outside = maxOut(state, -1e9, 1e9) + safe;
  out.add('r', zs, int ? outside : clear);
  out.add('r', zs, clear);
  for (const di of passes) {
    const shift = op.infeed === 'flank' ? di * Math.tan(half) : 0;
    const x = rRef + sgn * di;
    out.add('r', zs + shift, clear);
    out.add('r', zs + shift, x);
    out.moves.push({ t: 't', z: zTo + shift, x });
    out.moves.push({ t: 'r', z: zTo + shift, x: clear, thr: true }); // dégagement en fin de filet
  }
  out.add('r', zs, clear);
  out.add('r', zs, outside);
  const rpmLimit = machine ? Math.floor((machine.feed.max * 0.9) / p) : null;
  const major = int ? rRef + depth : rRef;
  notes.push({ level: 'ok', text: `${int ? 'Intérieur' : 'Extérieur'} Ø ${fmt(2 * major)} × ${fmt(p)}, profondeur ${fmt(depth)} mm en ${passes.length} passe(s).` });
  return { moves: out.moves, diameter: 2 * major, pitch: p, rpmLimit, thread: { zA: zTo, zB: zFrom, pitch: p, depth, major, minor: major - depth, ext: !int, angle: tool.angle || 60 } };
}

// ------------------------------------------------------------------ tronçonnage
function genPart(op, tool, ctx, v, g, notes) {
  const { setup, state, safe } = ctx;
  const out = new Out();
  const w = g.width, L = setup.length;
  const zp = op.z ?? (-L - w);
  if (zp < setup.chuckZ + 0.5) notes.push({ level: 'error', text: 'L’outil à tronçonner touche les mors : sors plus le brut du mandrin.' });
  if (zp + w > -L + 0.01) notes.push({ level: 'warn', text: 'La lame mord dans la pièce.' });
  const top = maxOut(state, zp, zp + w);
  const clearX = maxOut(state, -1e9, 1e9) + safe;
  const xEnd = -0.2;
  if (tool.depth < top - 0.01) notes.push({ level: 'error', text: `La lame ne descend que de ${fmt(tool.depth)} mm : il en faut ${fmt(top)} pour atteindre le centre.` });
  out.add('r', frontOf(state) + safe, clearX);
  out.add('r', zp, clearX);
  out.add('r', zp, top + 0.5);
  const peck = op.peck > 0 ? op.peck : Infinity;
  const slow = Math.max(0, op.slow || 0);
  let x = top + 0.5;
  while (x > xEnd + 1e-6) {
    let xn = Math.max(xEnd, x - peck);
    if (slow > 0 && x > slow + 1e-6 && xn < slow) xn = slow; // fin de coupe ralentie près du centre
    out.add(x <= slow + 1e-6 ? 'p' : 'f', zp, xn);
    x = xn;
    if (x > xEnd + 1e-6 && isFinite(peck)) out.add('r', zp, x + 0.3);
  }
  out.add('r', zp, clearX);
  notes.push({ level: 'ok', text: `Tronçonnage en Z ${fmt(zp)} (coin gauche de la lame) : face arrière en Z ${fmt(zp + w)}.` });
  return { moves: out.moves, diameter: setup.stock.d };
}

const finite = (v, def) => (isFinite(v) ? v : def);
const fmt = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
