// Modèle 3D d'un tour : géométrie simple générée depuis les dimensions, chaque partie pouvant être
// remplacée par un fichier STL / OBJ importé.
// Vue : x le long du banc (face des mors en x = 0, vers la contre-pointe), y vers l'arrière, z vers le haut
// (dessus du banc à 0, axe de broche à centerHeight).
// `lathe` est le groupe dans lequel on dessine dans le repère tour (z = axe, x = rayon dans le plan de l'outil,
// z = 0 à la face avant de la pièce) : pièce, brut, trajets, outil.
import * as THREE from 'three';
import { PARTS } from './machine.js';
import { machines } from './machineStore.js';
import { toolGeometry } from '../cam/lathe.js';

const COLORS = { bed: '#4b5563', headstock: '#3d4654', chuck: '#9aa1ab', jaw: '#6b7280', carriage: '#f26b0f', cross: '#2c323c', tailstock: '#3d4654', tool: '#c9ced6', insert: '#e8b04a' };

export class MachineModel {
  constructor(machine) {
    this.machine = machine;
    this.root = new THREE.Group();
    this.visual = new THREE.Group();
    this.root.add(this.visual);
    this.nodes = {};
    for (const p of PARTS) {
      const n = new THREE.Group();
      n.name = p.id;
      this.nodes[p.id] = n;
      this.visual.add(n);
    }
    this.jaws = new THREE.Group();
    this.visual.add(this.jaws);
    this.lathe = new THREE.Group();
    this.lathe.matrixAutoUpdate = false;
    this.root.add(this.lathe);
    this.toolNode = new THREE.Group();
    this.lathe.add(this.toolNode);
    this.tool = null;
    this.work = { chuckZ: -60, stockR: 20, grip: 20 };
    this.pose = { x: 30, z: 20 };
    this.side = machine.turret === 'rear' ? 1 : -1;
    this.updateFrame();
    this.ready = this.build();
  }

  async build() {
    const m = this.machine;
    for (const p of PARTS) {
      const node = this.nodes[p.id];
      for (const c of [...node.children]) { node.remove(c); disposeTree(c); }
      const ref = m.models[p.id];
      if (ref && ref.meshId) {
        const rec = await machines.getMesh(ref.meshId);
        if (rec) { node.add(importedPart(rec, ref, COLORS[p.id])); continue; }
      }
      if (ref && ref.hidden) continue;
      node.add(defaultPart(p.id, m));
    }
    this.buildJaws();
    this.setTool(this.tool);
    this.setPose(this.pose);
  }

  /** Repère tour → vue. */
  updateFrame() {
    const s = this.side, H = this.machine.centerHeight;
    const mtx = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, s, 0), new THREE.Vector3(0, 0, s), new THREE.Vector3(1, 0, 0));
    mtx.setPosition(-this.work.chuckZ, 0, H);
    this.lathe.matrix.copy(mtx);
    this.lathe.matrixWorldNeedsUpdate = true;
  }

  /** Brut serré : face des mors (chuckZ, repère tour), rayon serré, longueur serrée. */
  setWork({ chuckZ, stockR, grip }) {
    this.work = { chuckZ: chuckZ ?? this.work.chuckZ, stockR: stockR ?? this.work.stockR, grip: grip ?? this.work.grip };
    this.updateFrame();
    this.buildJaws();
    this.setPose(this.pose);
  }

  buildJaws() {
    for (const c of [...this.jaws.children]) { this.jaws.remove(c); disposeTree(c); }
    const ref = this.machine.models.chuck;
    if (ref && (ref.hidden || ref.meshId)) return;
    const ch = this.machine.chuck, H = this.machine.centerHeight;
    const r0 = this.work.stockR, r1 = r0 + ch.jawHeight, L = this.work.grip, w = Math.max(10, ch.diameter * 0.16);
    const mt = mat(COLORS.jaw, { metalness: 0.5, roughness: 0.4 });
    const n = ch.jaws || 3;
    for (let k = 0; k < n; k++) {
      const a = Math.PI / 2 + (k * 2 * Math.PI) / n;
      const b = new THREE.Mesh(new THREE.BoxGeometry(L, r1 - r0, w), mt);
      const g = new THREE.Group();
      b.position.set(-L / 2, (r0 + r1) / 2, 0);
      g.add(b);
      // marche du mors (dos)
      const b2 = new THREE.Mesh(new THREE.BoxGeometry(Math.max(4, L * 0.4), ch.jawHeight * 0.8, w), mt);
      b2.position.set(-L + Math.max(4, L * 0.4) / 2, r1 + ch.jawHeight * 0.4, 0);
      g.add(b2);
      g.rotation.x = a - Math.PI / 2;
      g.position.set(0, 0, H);
      this.jaws.add(g);
    }
    // le mandrin se décale avec la longueur serrée
    this.nodes.chuck.position.x = -L;
    this.nodes.headstock.position.x = -L;
  }

  /** Outil monté (dessiné dans le repère tour, pointe au point piloté). */
  setTool(tool) {
    this.tool = tool;
    for (const c of [...this.toolNode.children]) { this.toolNode.remove(c); disposeTree(c); }
    if (tool) this.toolNode.add(toolObject(tool));
  }

  /** Position du point piloté (repère tour : x = rayon, z). */
  setPose(p) {
    this.pose = { ...this.pose, ...p };
    const { x, z } = this.pose;
    this.toolNode.position.set(x, 0, z);
    // traînard et chariot transversal suivent la pointe
    const wx = z - this.work.chuckZ, wy = this.side * x;
    this.nodes.carriage.position.set(wx, 0, 0);
    this.nodes.cross.position.set(wx, wy, 0);
  }

  setVisible(on) { this.visual.visible = on; }

  bounds() {
    const b = new THREE.Box3().setFromObject(this.root);
    return { min: b.min.toArray(), max: b.max.toArray(), size: b.getSize(new THREE.Vector3()).toArray(), center: b.getCenter(new THREE.Vector3()).toArray() };
  }

  dispose() { disposeTree(this.root); }
}

const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0.15, ...o });
const box = (x0, x1, y0, y1, z0, z1, material) => {
  const b = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, x1 - x0), Math.max(0.1, y1 - y0), Math.max(0.1, z1 - z0)), material);
  b.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return b;
};
const cylX = (r, x0, x1, y, z, material, seg = 48) => {
  const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Math.max(0.1, x1 - x0), seg), material);
  c.rotation.z = Math.PI / 2;
  c.position.set((x0 + x1) / 2, y, z);
  return c;
};

/** Pièces par défaut. Traînard et chariot transversal dessinés autour de x = 0, y = 0 (déplacés par setPose). */
function defaultPart(id, m) {
  const g = new THREE.Group();
  const H = m.centerHeight, ch = m.chuck, s = m.turret === 'rear' ? 1 : -1;
  const bw = Math.max(140, m.swing * 0.75);
  const xHead = -ch.length - 230, xEnd = m.bedLength || m.travel.z + 250;
  switch (id) {
    case 'bed': {
      const mt = mat(COLORS.bed);
      g.add(box(xHead, xEnd, -bw / 2, bw / 2, -60, 0, mt));
      g.add(box(xHead, xEnd, -bw / 2 - 10, -bw / 2 + 25, -6, 4, mat('#9aa1ab', { metalness: 0.6, roughness: 0.35 }))); // glissières
      g.add(box(xHead, xEnd, bw / 2 - 25, bw / 2 + 10, -6, 4, mat('#9aa1ab', { metalness: 0.6, roughness: 0.35 })));
      g.add(box(xHead, xHead + 120, -bw / 2 - 20, bw / 2 + 20, -260, -60, mt));
      g.add(box(xEnd - 120, xEnd, -bw / 2 - 20, bw / 2 + 20, -260, -60, mt));
      break;
    }
    case 'headstock': {
      const mt = mat(COLORS.headstock);
      g.add(box(xHead, -ch.length - 15, -bw / 2 - 10, bw / 2 + 10, 0, H + ch.diameter / 2 + 40, mt));
      g.add(cylX(ch.diameter * 0.28, -ch.length - 15, -ch.length, 0, H, mat('#6b7280', { metalness: 0.5 })));
      break;
    }
    case 'chuck': {
      g.add(cylX(ch.diameter / 2, -ch.length, 0, 0, H, mat(COLORS.chuck, { metalness: 0.65, roughness: 0.3 }), 64));
      break;
    }
    case 'carriage': {
      g.add(box(-70, 70, -bw / 2 - 15, bw / 2 + 15, 0, 28, mat(COLORS.carriage)));
      break;
    }
    case 'cross': {
      // chariot transversal + tourelle : le porte-outil est du côté de l'outil (s), dans le plan de l'axe
      const mt = mat(COLORS.cross);
      g.add(box(-50, 50, s * 30 - 60, s * 30 + 60, 28, H - 24, mt));
      g.add(box(-32, 32, s * 52 - 32, s * 52 + 32, H - 24, H - 10, mat('#5b6472')));
      g.add(box(-32, 32, s * 52 - 32, s * 52 + 32, H + 10, H + 34, mat('#5b6472')));
      break;
    }
    case 'tailstock': {
      const mt = mat(COLORS.tailstock);
      const x0 = xEnd - 170;
      g.add(box(x0, x0 + 140, -bw / 2 + 10, bw / 2 - 10, 0, H + 30, mt));
      g.add(cylX(16, x0 - 50, x0, 0, H, mat('#9aa1ab', { metalness: 0.6, roughness: 0.3 }), 32));
      const cone = new THREE.Mesh(new THREE.ConeGeometry(10, 22, 24), mat('#c9ced6', { metalness: 0.7, roughness: 0.25 }));
      cone.rotation.z = Math.PI / 2; cone.position.set(x0 - 61, 0, H);
      g.add(cone);
      break;
    }
    default:
  }
  return g;
}

/** Outil dans le repère tour, point piloté à l'origine. */
export function toolObject(tool) {
  const g = new THREE.Group();
  const geo = toolGeometry(tool);
  const insert = mat(COLORS.insert, { metalness: 0.5, roughness: 0.35 });
  const steel = mat('#5b6472', { metalness: 0.5, roughness: 0.4 });
  const sx = geo.mirrored ? -1 : 1;
  if (tool.type === 'drill') {
    const d = geo.d, tip = geo.tipLen, L = Math.max(tip + 1, tool.fluteLen || 40);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(d / 2, d / 2, L - tip, 32), insert);
    body.rotation.x = Math.PI / 2; body.position.z = tip + (L - tip) / 2;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(d / 2, tip, 32), insert);
    cone.rotation.x = -Math.PI / 2; cone.position.z = tip / 2;
    const shank = new THREE.Mesh(new THREE.CylinderGeometry(d / 2, d / 2, 40, 32), steel);
    shank.rotation.x = Math.PI / 2; shank.position.z = L + 20;
    g.add(body, cone, shank);
    return g;
  }
  // plaquette : contour (dz, dx) extrudé de part et d'autre du plan de coupe
  const shape = new THREE.Shape(geo.outline.map(([dz, dx]) => new THREE.Vector2(sx * dx, dz)));
  const ex = new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: false });
  ex.translate(0, 0, -2);
  // la forme est dans le plan (x, y) ; on la met dans le plan (x, z) du repère tour
  ex.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(ex, insert);
  m.material.side = THREE.DoubleSide;
  g.add(m);
  // porte-outil
  let zmin = Infinity, zmax = -Infinity, xmax = 0;
  for (const [dz, dx] of geo.outline) { zmin = Math.min(zmin, dz); zmax = Math.max(zmax, dz); xmax = Math.max(xmax, dx); }
  const sh = tool.shank || 16;
  if (tool.type === 'bore' || (tool.type === 'thread' && tool.internal)) {
    const barD = Math.max(4, (tool.minBore || 10) * 0.75);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(barD / 2, barD / 2, 160, 32), steel);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(-(xmax * 0.3 + barD / 2), 0, zmax + 80 - 2);
    g.add(bar);
  } else {
    const top = xmax * 0.55, z0 = Math.min(zmin, zmax - sh);
    const b = new THREE.Mesh(new THREE.BoxGeometry(80, sh * 0.8, Math.max(sh, zmax - z0)), steel);
    b.position.set(top + 40, 0, (z0 + zmax) / 2);
    g.add(b);
  }
  return g;
}

function importedPart(rec, ref, fallbackColor) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(rec.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(rec.indices), 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: ref.color || fallbackColor, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }));
  if (ref.offset) mesh.position.set(ref.offset[0] || 0, ref.offset[1] || 0, ref.offset[2] || 0);
  return mesh;
}

export function disposeTree(o) {
  o.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
    if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m.dispose());
  });
}
