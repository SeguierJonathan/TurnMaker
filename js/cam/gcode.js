// G-code de tour 2 axes (grblHAL mode tour, LinuxCNC, FluidNC).
// Z depuis le zéro pièce ; X au diamètre (G7) ou au rayon (G8) selon la machine.
import { opType } from './ops.js';
import { toolTypeName } from './tools.js';
import { usesDiameter } from '../machine/machine.js';

const n3 = (v) => { const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
const n4 = (v) => { const s = (Math.round(v * 10000) / 10000).toFixed(4).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

/** program : résultat de computeProgram. Retourne [{ name, text, rows, moveLine, tools, lines }]. */
export function buildGcode(program, machine, projectName = 'piece') {
  const { ctx, items } = program;
  const list = items.filter((it) => it.tool && it.moves.length);
  if (!ctx || !list.length) return [];
  const base = (projectName || 'piece').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\-]+/g, '_');
  const total = list.reduce((s, it) => s + it.moves.length, 0);
  let acc = 0;
  const first = new Map(list.map((it) => { const v = acc; acc += it.moves.length; return [it, v]; }));
  const moveLine = new Int32Array(total).fill(-1);
  const L = file(list, ctx, machine, projectName, first, moveLine);
  return [{ name: `${base}.${machine.controller === 'linuxcnc' ? 'ngc' : 'nc'}`, text: L.join('\n') + '\n', rows: L, moveLine, tools: [...new Set(list.map((i) => i.tool.number))], lines: L.length }];
}

function file(items, ctx, machine, projectName, first, moveLine) {
  const L = [];
  const dia = usesDiameter(machine);
  const oz = ctx.originZ || 0;
  const X = (r) => n3(dia ? 2 * r : r), Z = (z) => n3(z - oz);
  const S = ctx.setup.stock;
  const lcnc = machine.controller === 'linuxcnc';
  L.push(`(TurnMaker - ${clean(projectName)})`);
  L.push(`(Machine : ${clean(machine.name)})`);
  L.push(`(Brut : D${n3(S.d)}${S.bore ? ' x d' + n3(S.bore) : ''}, sortie des mors ${n3(S.stickout)} mm)`);
  L.push(`(Zero piece G54 : Z0 ${ctx.originZ ? 'face avant du brut' : 'face avant de la piece finie'}, X0 axe de broche)`);
  L.push(`(X au ${dia ? 'diametre' : 'rayon'})`);
  for (const it of items) L.push(`(  ${clean(it.op.name)} : T${it.tool.number} ${clean(it.tool.name)})`);
  L.push(`G18 G21 G90 G40 ${dia ? 'G7' : (machine.controller === 'fluidnc' ? '' : 'G8')}`.trim());
  L.push('G54');
  const zChange = S.front + (machine.toolChangeZ || 30);
  const xChange = S.r + 10;
  let curTool = null, mode = null, feed = null, spin = null, feedMode = null;
  const p = { x: null, z: null };
  const coolOn = machine.coolant === 'm7' ? 'M7' : machine.coolant === 'm8' ? 'M8' : null;
  const dir = machine.spindle.dir === 'M4' ? 'M4' : 'M3';
  const goChange = () => { L.push(`G0 X${X(xChange)}`, `G0 Z${Z(zChange)}`); p.x = xChange; p.z = zChange; mode = 'G0'; };
  for (const it of items) {
    const t = it.tool, v = it.v;
    L.push('');
    L.push(`(--- ${clean(it.op.name)} : ${opType(it.op.type).name} ---)`);
    if (!curTool || curTool.id !== t.id) {
      if (curTool) { L.push('M5'); if (coolOn) L.push('M9'); spin = null; }
      goChange();
      L.push(`(Outil T${t.number} : ${clean(t.name)}, ${clean(toolTypeName(t.type).toLowerCase())})`);
      if (machine.toolChange === 'turret') L.push(`T${String(t.number).padStart(2, '0')}${String(t.number).padStart(2, '0')}`);
      else if (machine.toolChange === 'm6') L.push(`T${t.number} M6${lcnc ? ' G43' : ''}`);
      else if (curTool) L.push(`(Monter l outil T${t.number} : ${clean(t.name)}, refaire les zeros)`, 'M0');
      curTool = t;
    }
    // broche : vitesse de coupe constante ou rotation fixe
    const sp = v.css ? `G96 ${lcnc ? `D${Math.round(v.maxRpm)} ` : ''}S${Math.round(v.vc)} ${dir}` : `G97 S${Math.round(it.rpm)} ${dir}`;
    if (sp !== spin) {
      L.push(sp);
      if (machine.spindle.dwell > 0 && !spin) L.push(`G4 P${n3(machine.spindle.dwell)}`);
      if (coolOn && !spin) L.push(coolOn);
      spin = sp;
    }
    const fm = v.css ? 'G95' : 'G94';
    if (fm !== feedMode) { L.push(fm); feedMode = fm; feed = null; }
    const m0 = first.get(it);
    for (let q = 0; q < it.moves.length; q++) {
      const m = it.moves[q];
      moveLine[m0 + q] = L.length - 1;
      const g = m.t === 'r' ? 'G0' : m.t === 't' ? 'G33' : 'G1';
      let s = '';
      if (p.x === null || n3(m.x) !== n3(p.x)) s += ` X${X(m.x)}`;
      if (p.z === null || n3(m.z) !== n3(p.z) || g === 'G33') s += ` Z${Z(m.z)}`;
      if (!s) continue;
      let line = (g !== mode || g === 'G33' ? g : '') + s;
      if (g === 'G33') line += ` K${n4(v.pitch)}`;
      if (g === 'G1') {
        const f = v.css ? Math.round((m.t === 'p' ? 0.5 : 1) * v.f * 1000) / 1000 : Math.max(1, Math.round((m.t === 'p' ? 0.5 : 1) * v.f * it.rpm));
        if (f !== feed) { line += ` F${v.css ? n3(f) : f}`; feed = f; }
      }
      L.push(line.trim());
      moveLine[m0 + q] = L.length - 1;
      mode = g;
      p.x = m.x; p.z = m.z;
    }
  }
  L.push('');
  goChange();
  L.push('M5');
  if (coolOn) L.push('M9');
  L.push('M30');
  return L;
}

const clean = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[()]/g, '').replace(/[^\x20-\x7e]/g, '');
