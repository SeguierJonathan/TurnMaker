// Objets 3D du tournage, dans le repère tour (groupe MachineModel.lathe) : pièce, profil, brut,
// trajets d'outil, pièce simulée (révolution des colonnes de matière).
import * as THREE from 'three';
import { disposeTree } from '../machine/machineModel.js';
import { simplify } from '../cam/lathe.js';

const OP_COLORS = ['#2f6fdb', '#3f9c35', '#b04fd1', '#0fa3a3', '#d6364f', '#c78a00', '#5a67d8', '#e05f05'];
export const opColor = (i) => OP_COLORS[i % OP_COLORS.length];

export function meshObject(mesh, color, opts = {}) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(mesh.indices), 1));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.3, side: THREE.DoubleSide, ...opts }));
}

/** Révolution d'un polygone méridien [[z, r]] (fermé) autour de l'axe z. */
function revolveGeometry(poly, segs = 72, colors = null) {
  const n = poly.length;
  const pos = new Float32Array(n * (segs + 1) * 3), col = colors ? new Float32Array(n * (segs + 1) * 3) : null;
  for (let i = 0; i < n; i++) {
    const [z, r] = poly[i];
    for (let j = 0; j <= segs; j++) {
      const a = (j / segs) * Math.PI * 2, k = (i * (segs + 1) + j) * 3;
      pos[k] = r * Math.cos(a); pos[k + 1] = r * Math.sin(a); pos[k + 2] = z;
      if (col) { col[k] = colors[i * 3]; col[k + 1] = colors[i * 3 + 1]; col[k + 2] = colors[i * 3 + 2]; }
    }
  }
  const idx = [];
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = 0; j < segs; j++) {
      const a = i * (segs + 1) + j, b = a + 1, c = i2 * (segs + 1) + j, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Brut : cylindre (ou tube) transparent. */
export function stockObject(stock, opacity = 0.18) {
  const g = new THREE.Group();
  const r = stock.r, ri = stock.bore / 2, z0 = stock.back, z1 = stock.front;
  const poly = ri > 0 ? [[z0, ri], [z0, r], [z1, r], [z1, ri]] : [[z0, 0], [z0, r], [z1, r], [z1, 0]];
  const geo = revolveGeometry(poly, 72);
  g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#c9cdd3', transparent: true, opacity, depthWrite: false, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide })));
  const edge = (z, rr) => { const c = new THREE.EllipseCurve(0, 0, rr, rr, 0, Math.PI * 2); const p = c.getPoints(72).map((v) => new THREE.Vector3(v.x, v.y, z)); return new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), new THREE.LineBasicMaterial({ color: '#7d8590' })); };
  g.add(edge(z0, r), edge(z1, r));
  return g;
}

/** Profil de la pièce (demi-coupe) dans le plan de l'outil. */
export function profileObject(profile, color = '#f26b0f') {
  const g = new THREE.Group();
  const line = (pts) => {
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map(([z, r]) => new THREE.Vector3(r, 0, z)));
    const l = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest: false }));
    l.renderOrder = 5;
    return l;
  };
  g.add(line(profile.outer));
  if (profile.inner) g.add(line(profile.inner));
  // axe
  const z0 = profile.outer[0][0] - 10, z1 = 10;
  const ax = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, z0), new THREE.Vector3(0, 0, z1)]), new THREE.LineDashedMaterial({ color: '#8a919c', dashSize: 3, gapSize: 2 }));
  ax.computeLineDistances();
  g.add(ax);
  return g;
}

/** Zéro pièce : petit repère X (rayon) / Z (axe). */
export function originObject(z, L = 15) {
  const g = new THREE.Group();
  const axis = (dir, color) => {
    const a = new THREE.ArrowHelper(new THREE.Vector3(...dir), new THREE.Vector3(0, 0, 0), L, color, L * 0.25, L * 0.12);
    a.line.material.depthTest = false; a.cone.material.depthTest = false;
    a.renderOrder = 10;
    return a;
  };
  g.add(axis([1, 0, 0], '#d6364f'), axis([0, 0, 1], '#2f6fdb'));
  const dot = new THREE.Mesh(new THREE.SphereGeometry(L * 0.08, 16, 8), new THREE.MeshBasicMaterial({ color: '#f26b0f', depthTest: false }));
  dot.renderOrder = 11;
  g.add(dot);
  g.position.set(0, 0, z);
  return g;
}

/**
 * Trajets d'outil (plan de l'outil). items : [{ op, moves }] ; selected : opération mise en avant.
 * Rapides en rouge pointillé, plongées en orange, filetage en violet, coupe dans la couleur de l'opération.
 */
export function pathsObject(items, selected = null, opts = {}) {
  const g = new THREE.Group();
  items.forEach((it, idx) => {
    if (!it.moves || it.moves.length < 2) return;
    const dim = selected && it.op.id !== selected;
    const cut = [], rap = [], plu = [], thr = [];
    for (let k = 1; k < it.moves.length; k++) {
      const a = it.moves[k - 1], b = it.moves[k];
      const arr = b.t === 'r' ? rap : b.t === 'p' ? plu : b.t === 't' ? thr : cut;
      arr.push(a.x, 0, a.z, b.x, 0, b.z);
    }
    const color = opts.colorOf ? opts.colorOf(it, idx) : opColor(idx);
    const seg = (arr, material) => {
      if (!arr.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
      const l = new THREE.LineSegments(geo, material);
      if (material.isLineDashedMaterial) l.computeLineDistances();
      l.renderOrder = 4;
      g.add(l);
    };
    seg(cut, new THREE.LineBasicMaterial({ color, transparent: dim, opacity: dim ? 0.18 : 1, depthTest: false }));
    seg(thr, new THREE.LineBasicMaterial({ color: '#8b5cf6', transparent: dim, opacity: dim ? 0.18 : 1, depthTest: false }));
    if (!dim && opts.rapids !== false) seg(rap, new THREE.LineDashedMaterial({ color: '#e2401c', dashSize: 1.5, gapSize: 1.5, transparent: true, opacity: 0.7, depthTest: false }));
    if (!dim) seg(plu, new THREE.LineBasicMaterial({ color: '#f59e0b', depthTest: false }));
  });
  return g;
}

/**
 * Pièce simulée : révolution des colonnes de matière. Filetages dessinés en hélice.
 * mode : 'stock' (métal) ou 'compare' (bleu : matière restante, vert : à la cote, rouge : pièce entamée).
 */
export class SimPartMesh {
  constructor(sim) {
    this.sim = sim;
    this.root = new THREE.Group();
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.55, side: THREE.DoubleSide });
    this.mode = 'stock';
  }
  setMode(mode) { this.mode = mode; }

  update(state, dev = null) {
    for (const c of [...this.root.children]) { this.root.remove(c); c.geometry.dispose(); }
    const { cols } = this.sim;
    const { rOut, rIn } = state;
    const z = (i) => cols.z0 + i * cols.res;
    const base = [0.74, 0.76, 0.8], cut = [0.86, 0.87, 0.9];
    const initR = this.sim.init.rOut, initRi = this.sim.init.rIn;
    const colorOf = (i, inner) => {
      if (this.mode === 'compare' && dev) {
        const d = inner ? dev.dIn[i] : dev.dOut[i];
        if (!Number.isNaN(d)) {
          if (d < -0.02) return [0.86, 0.2, 0.25];
          if (d <= 0.05) return [0.3, 0.7, 0.3];
          const t = Math.min(1, d / 2); return [0.45 - 0.25 * t, 0.65 - 0.3 * t, 0.95];
        }
      }
      const touched = inner ? rIn[i] > initRi[i] + 1e-3 : rOut[i] < initR[i] - 1e-3;
      return touched ? cut : base;
    };
    // morceaux de matière (séparés par les colonnes vides)
    let i = 0;
    while (i < cols.n) {
      while (i < cols.n && rOut[i] - rIn[i] <= 1e-4) i++;
      if (i >= cols.n) break;
      let j = i;
      while (j + 1 < cols.n && rOut[j + 1] - rIn[j + 1] > 1e-4) j++;
      this.addPiece(state, i, j, z, colorOf);
      i = j + 1;
    }
  }

  addPiece(state, i0, i1, z, colorOf) {
    const { rOut, rIn, threads } = state;
    // profils en marches (deux points par colonne), simplifiés ; zones filetées gardées en entier
    // sous un filet, la surface pleine passe au fond du filet (l'hélice est dessinée à part)
    const ro = (i) => { let r = rOut[i]; const zc = z(i) + 0.5 * (z(i + 1) - z(i)); for (const th of threads || []) if (th.ext && zc >= th.zA && zc <= th.zB) r = Math.min(r, th.major - th.depth); return r; };
    const ri = (i) => { let r = rIn[i]; const zc = z(i) + 0.5 * (z(i + 1) - z(i)); for (const th of threads || []) if (!th.ext && zc >= th.zA && zc <= th.zB) r = Math.max(r, th.minor + th.depth); return r; };
    const outer = [[z(i0), ro(i0), i0]], inner = [[z(i0), ri(i0), i0]];
    for (let i = i0; i <= i1; i++) { const zc = (z(i) + z(i + 1)) / 2; outer.push([zc, ro(i), i]); inner.push([zc, ri(i), i]); }
    outer.push([z(i1 + 1), ro(i1), i1]); inner.push([z(i1 + 1), ri(i1), i1]);
    const so = simplify(outer, 0.004), si = simplify(inner, 0.004);
    const poly = [], colors = [];
    const push = (p, c) => { poly.push([p[0], p[1]]); colors.push(...c); };
    for (const p of so) push(p, colorOf(p[2], false));
    for (let k = si.length - 1; k >= 0; k--) push(si[k], colorOf(si[k][2], true));
    const geo = revolveGeometry(poly, 72, colors);
    this.root.add(new THREE.Mesh(geo, this.material));
    for (const th of threads || []) this.addThread(th, z(i0), z(i1 + 1));
  }

  /** Filet : surface en hélice entre le sommet et le fond atteint. */
  addThread(th, za, zb) {
    const z0 = Math.max(th.zA, za), z1 = Math.min(th.zB, zb);
    if (z1 - z0 < th.pitch * 0.5) return;
    const segs = 96, nz = Math.max(8, Math.ceil((z1 - z0) / (th.pitch / 16)));
    const tan = Math.tan((th.angle / 2) * Math.PI / 180);
    const pos = new Float32Array((nz + 1) * (segs + 1) * 3);
    for (let i = 0; i <= nz; i++) {
      const zz = z0 + (z1 - z0) * i / nz;
      for (let j = 0; j <= segs; j++) {
        const a = (j / segs) * Math.PI * 2;
        const u = (((zz + (a / (2 * Math.PI)) * th.pitch) / th.pitch) % 1 + 1) % 1;
        const s = Math.abs(u - 0.5) * th.pitch;
        const cutD = Math.max(0, th.depth - s / tan);
        const r = th.ext ? th.major - cutD + 0.01 : th.minor + cutD - 0.01;
        const k = (i * (segs + 1) + j) * 3;
        pos[k] = r * Math.cos(a); pos[k + 1] = r * Math.sin(a); pos[k + 2] = zz;
      }
    }
    const idx = [];
    for (let i = 0; i < nz; i++) for (let j = 0; j < segs; j++) {
      const a = i * (segs + 1) + j, b = a + 1, c = a + segs + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#d5d8de', roughness: 0.35, metalness: 0.6, side: THREE.DoubleSide })));
  }

  dispose() { disposeTree(this.root); }
}

export { revolveGeometry };
