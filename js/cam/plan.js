// Programme complet : mise en position + toutes les opérations, avec cache par opération.
// La matière restante (colonnes) est suivie d'une opération à l'autre : chaque opération part de ce
// que les précédentes ont laissé.
import { computeSetup } from './setup.js';
import { generateOp, opValues, opType, toolFilter } from './ops.js';
import { tools } from './tools.js';
import { toolGeometry } from './lathe.js';
import { createColumns, cloneColumns, stamp } from './columns.js';

const opCache = new Map();

export function buildContext(project, machine) {
  const setup = computeSetup(project, machine);
  if (!setup.model) return null;
  const safe = machine ? machine.safe : 2;
  return { setup, safe, machine, rapid: machine ? machine.feed.rapid : 1500, originZ: setup.originZ };
}

/** Enlève la matière d'une liste de mouvements (hors filetage). */
export function applyMoves(state, tool, moves) {
  const g = toolGeometry(tool);
  for (let k = 1; k < moves.length; k++) {
    const m = moves[k];
    if (m.t === 't' || m.thr) continue;
    stamp(state, g.env, g.mirrored, moves[k - 1], m);
  }
}

/**
 * Calcule toutes les opérations. Retourne { ctx, items:[{ op, tool, v, moves, notes, rpm, time, length }], checks }.
 */
export async function computeProgram(project, machine, onProgress = null) {
  const ctx = buildContext(project, machine);
  if (!ctx) return { ctx: null, items: [], checks: [{ level: 'warn', text: 'Importe ou dessine d’abord une pièce dans Préparation.' }] };
  const items = [];
  let state = createColumns(ctx.setup);
  ctx.initial = cloneColumns(state);
  let chain = JSON.stringify([project.setup, project.bodies.filter((b) => b.visible).map((b) => b.id), machine && [machine.id, machine.safe, machine.chuck, machine.spindle, machine.feed, machine.controller]]);
  const ops = project.ops.filter((o) => o.enabled);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const tool = tools.resolve(op.toolId, opType(op.type).tools, toolFilter(op));
    if (!tool) { items.push({ op, tool: null, moves: [], notes: [{ level: 'error', text: 'Aucun outil compatible dans la bibliothèque.' }], time: 0, length: 0 }); continue; }
    const v = opValues(op, tool, machine);
    chain = chain + '|' + JSON.stringify([op, tool]);
    let r = opCache.get(op.id);
    if (!r || r.key !== chain) {
      if (onProgress) { onProgress(i, ops.length, op); await new Promise((res) => setTimeout(res, 0)); }
      const t0 = performance.now();
      const g = generateOp(op, tool, { ...ctx, state }, v);
      const after = cloneColumns(state);
      applyMoves(after, tool, g.moves);
      r = { key: chain, ...g, after, ms: performance.now() - t0 };
      opCache.set(op.id, r);
    }
    state = cloneColumns(r.after);
    const vv = { ...v, rpm: r.rpm, pitch: r.pitch };
    const st = stats(r.moves, vv, machine);
    items.push({ op, tool, v: vv, moves: r.moves, notes: r.notes, rpm: r.rpm, thread: r.thread, ...st });
  }
  ctx.final = state;
  return { ctx, items, checks: ctx.setup.checks };
}

/** Avance (mm/min) d'un mouvement : f (mm/tr) × rotation ; en vitesse de coupe constante, la rotation dépend du rayon. */
export function feedOf(m, v, x) {
  const rpm = v.css ? Math.max(v.minRpm || 50, Math.min(v.maxRpm, (v.vc * 1000) / (2 * Math.PI * Math.max(0.5, Math.abs(x))))) : v.rpm;
  if (m.t === 't') return rpm * (v.pitch || 1);
  return Math.max(1, (m.t === 'p' ? 0.5 : 1) * v.f * rpm);
}

/** Durée (s) et longueur (mm) d'une liste de mouvements. */
export function stats(moves, v, machine) {
  let time = 0, length = 0, cut = 0;
  const rapid = machine ? machine.feed.rapid : 1500;
  let p = null;
  for (const m of moves) {
    if (p) {
      const d = Math.hypot(m.x - p.x, m.z - p.z);
      length += d;
      const f = m.t === 'r' ? rapid : feedOf(m, v, (m.x + p.x) / 2);
      time += (d / Math.max(1, f)) * 60;
      if (m.t !== 'r') cut += d;
    }
    p = m;
  }
  return { time, length, cut };
}
