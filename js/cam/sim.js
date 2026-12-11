// Simulation au tour : la matière est une suite de colonnes (rayon extérieur / alésage) creusées par la
// forme de l'outil balayée le long de chaque mouvement. Instantanés réguliers pour revenir en arrière.
import { toolGeometry, createDrop, evalAt } from './lathe.js';
import { createColumns, cloneColumns, stamp, colZ } from './columns.js';
import { feedOf } from './plan.js';

/**
 * program : résultat de computeProgram. Retourne
 * { cols, init, final, moves (avec .item), times, total, at(k, frac) → état, pose(t), compare(état), summary(), collisions }.
 * État : { rOut, rIn, threads: [{ zA, zB, pitch, depth (atteinte), major, ext, angle }] }.
 */
export function createSim(program, quality = 'normal') {
  const { ctx, items } = program;
  const setup = ctx.setup;
  const res = { rapide: 0.08, normal: 0.04, fin: 0.02 }[quality] || 0.04;
  const base = createColumns(setup, Math.max(res, (setup.stock.front - setup.stock.back) / 8000));
  const cols = { z0: base.z0, res: base.res, n: base.n };
  const geo = new Map();
  const geoOf = (tool) => { if (!geo.has(tool.id)) geo.set(tool.id, toolGeometry(tool)); return geo.get(tool.id); };
  // Mouvements à plat, avec leur opération et le temps cumulé
  const moves = [], times = [];
  let t = 0, prev = null;
  const rapid = ctx.rapid || 1500;
  items.forEach((it, idx) => {
    if (!it.tool) return;
    for (const m of it.moves) {
      if (prev) {
        const d = Math.hypot(m.x - prev.x, m.z - prev.z);
        t += (d / Math.max(1, m.t === 'r' ? rapid : feedOf(m, it.v, (m.x + prev.x) / 2))) * 60;
      }
      moves.push({ ...m, item: idx });
      times.push(t);
      prev = m;
    }
  });
  const toolAt = (k) => items[moves[k].item].tool;
  const newTool = (k) => k > 0 && moves[k - 1].item !== moves[k].item && toolAt(k - 1).id !== toolAt(k).id;

  // Filetages : profondeur atteinte selon l'avancement
  const threadItems = items.map((it, idx) => (it.thread ? { idx, ...it.thread } : null)).filter(Boolean);
  function threadsAt(k) {
    const out = [];
    for (const th of threadItems) {
      let depth = 0;
      for (let q = 0; q <= k && q < moves.length; q++) {
        const m = moves[q];
        if (m.item !== th.idx || m.t !== 't') continue;
        depth = Math.max(depth, th.ext ? th.major - m.x : m.x - th.minor);
      }
      if (depth > 0) out.push({ ...th, depth: Math.min(depth, th.depth) });
    }
    return out;
  }

  const apply = (state, k, frac = 1) => {
    const a = moves[k - 1], b = moves[k];
    if (b.t === 't' || b.thr) return 0;
    const g = geoOf(toolAt(k));
    const bb = frac >= 1 ? b : { z: a.z + (b.z - a.z) * frac, x: a.x + (b.x - a.x) * frac };
    return stamp(state, g.env, g.mirrored, a, bb);
  };

  // Passe complète : instantanés + collisions
  const collisions = [];
  const init = cloneColumns(base);
  const S = cloneColumns(base);
  const snaps = [{ k: 0, rOut: init.rOut.slice(), rIn: init.rIn.slice() }];
  const every = Math.max(50, Math.ceil(moves.length / 100));
  const chuckDrops = new Map();
  const chuckDrop = (tool) => {
    if (!chuckDrops.has(tool.id)) { const g = geoOf(tool); chuckDrops.set(tool.id, g.mirrored ? null : createDrop([setup.jawProfile], g.env)); }
    return chuckDrops.get(tool.id);
  };
  for (let k = 1; k < moves.length; k++) {
    if (newTool(k)) continue;
    const b = moves[k], a = moves[k - 1];
    const removed = apply(S, k);
    const it = items[b.item];
    if (b.t === 'r' && !b.thr && removed > 0.05 && collisions.length < 200) collisions.push({ k, kind: 'rapid', z: b.z, x: b.x, text: `Déplacement rapide dans la matière (${it.op.name})` });
    const cd = chuckDrop(it.tool);
    if (cd && collisions.length < 200) {
      const n = Math.max(1, Math.ceil(Math.hypot(b.z - a.z, b.x - a.x) / 0.5));
      for (let s = 0; s <= n; s++) {
        const z = a.z + (b.z - a.z) * s / n, x = a.x + (b.x - a.x) * s / n;
        if (x < cd(z) - 0.01) { collisions.push({ k, kind: 'chuck', z, x, text: `L’outil touche le mandrin (${it.op.name})` }); break; }
      }
    }
    if (k % every === 0) snaps.push({ k, rOut: S.rOut.slice(), rIn: S.rIn.slice() });
  }
  const final = { rOut: S.rOut, rIn: S.rIn, threads: threadsAt(moves.length - 1) };

  // État courant (lecture) : continue si on avance, sinon repart d'un instantané
  const cur = cloneColumns(base);
  cur.k = 0;
  function at(k, frac = 0) {
    k = Math.max(0, Math.min(moves.length - 1, k));
    if (k === moves.length - 1 && frac === 0) return final;
    let s = snaps[0];
    for (const x of snaps) if (x.k <= k) s = x; else break;
    if (k < cur.k || s.k > cur.k || cur.partial) { cur.k = s.k; cur.rOut.set(s.rOut); cur.rIn.set(s.rIn); cur.partial = false; }
    for (let q = cur.k + 1; q <= k; q++) if (!newTool(q)) apply(cur, q);
    cur.k = k;
    if (frac > 0 && k + 1 < moves.length && !newTool(k + 1)) { apply(cur, k + 1, frac); cur.partial = true; }
    return { rOut: cur.rOut, rIn: cur.rIn, threads: threadsAt(k) };
  }

  /** Position de l'outil au temps t (s) : { k, frac, x, z, item, t }. */
  function pose(time) {
    if (!moves.length) return null;
    let lo = 0, hi = times.length - 1;
    if (time >= times[hi]) return { k: hi, frac: 0, ...moves[hi] };
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= time) lo = m; else hi = m; }
    const span = times[hi] - times[lo];
    const frac = span > 0 ? (time - times[lo]) / span : 1;
    const a = moves[lo], b = moves[hi];
    return { k: lo, frac, x: a.x + (b.x - a.x) * frac, z: a.z + (b.z - a.z) * frac, item: b.item, t: b.t };
  }

  // Pièce sur les colonnes
  const L = setup.length, prof = setup.profile;
  const partOut = new Float32Array(cols.n), partIn = new Float32Array(cols.n), inPart = new Uint8Array(cols.n);
  for (let i = 0; i < cols.n; i++) {
    const z = colZ(cols, i);
    if (z > -1e-3 || z < -L + 1e-3) continue;
    inPart[i] = 1;
    partOut[i] = evalAt(prof.outer, z, 'min') ?? 0;
    partIn[i] = prof.inner ? (evalAt(prof.inner, z, 'max') ?? 0) : 0;
  }
  for (const th of threadItems) for (let i = 0; i < cols.n; i++) { const z = colZ(cols, i); if (z >= th.zA - 0.5 && z <= th.zB + 0.01) inPart[i] = th.ext ? 2 : 3; }

  /** Écarts à la pièce : dOut (> 0 matière restante, < 0 pièce entamée), dIn (même sens). NaN : hors pièce. */
  function compare(state) {
    const dOut = new Float32Array(cols.n).fill(NaN), dIn = new Float32Array(cols.n).fill(NaN);
    for (let i = 0; i < cols.n; i++) {
      if (!inPart[i]) continue;
      const empty = state.rOut[i] - state.rIn[i] <= 1e-4;
      if (inPart[i] !== 2) dOut[i] = empty ? -partOut[i] : state.rOut[i] - partOut[i];
      if (inPart[i] !== 3) dIn[i] = empty ? -partOut[i] : partIn[i] - state.rIn[i];
    }
    return { dOut, dIn };
  }

  /** Bilan final : part des colonnes avec matière restante / pièce entamée. */
  function summary() {
    const { dOut, dIn } = compare(final);
    let n = 0, left = 0, gouge = 0, maxLeft = 0, maxGouge = 0;
    for (let i = 0; i < cols.n; i++) {
      if (!inPart[i]) continue;
      n++;
      const a = Number.isNaN(dOut[i]) ? 0 : dOut[i], b = Number.isNaN(dIn[i]) ? 0 : dIn[i];
      const l = Math.max(a, b), g = Math.min(a, b);
      if (l > 0.05) { left++; maxLeft = Math.max(maxLeft, l); }
      if (g < -0.02) { gouge++; maxGouge = Math.max(maxGouge, -g); }
    }
    return { cells: n, left: n ? left / n : 0, gouge: n ? gouge / n : 0, maxLeft, maxGouge };
  }

  return { cols, init, final, moves, times, total: t, at, pose, compare, summary, collisions, snapshots: snaps.length, inPart };
}
