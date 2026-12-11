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
    // broche : le mandrin et les mors tournent autour de l'axe (x vue, à la hauteur d'axe)
    this.spindle = new THREE.Group();
    this.spindle.position.z = machine.centerHeight;
    this.visual.add(this.spindle);
    this.spindle.add(this.nodes.chuck, this.jaws);
    this.nodes.chuck.position.z = -machine.centerHeight;
    this.jaws.position.z = -machine.centerHeight;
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
      node.add(defaultPart(p.id, m, { crossTop: this.crossTop() }));
    }
    this.built = true;
    this.buildJaws();
    this.setTool(this.tool);
    this.setPose(this.pose);
  }

  /** Dessus du chariot (hauteur vue) : sous le mandrin et les mors, pour passer dessous sans les toucher. */
  crossTop() {
    const m = this.machine, ch = m.chuck;
    const clear = Math.max(ch.diameter / 2, this.work.stockR + ch.jawHeight * 1.8) + 4;
    return Math.max(40, m.centerHeight - clear);
  }

  /** Chariot transversal par défaut, redessiné quand sa hauteur change. */
  rebuildCross() {
    const ref = this.machine.models.cross;
    if (!this.built || (ref && (ref.meshId || ref.hidden))) return;
    const node = this.nodes.cross;
    for (const c of [...node.children]) { node.remove(c); disposeTree(c); }
    node.add(defaultPart('cross', this.machine, { crossTop: this.crossTop() }));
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
    this.rebuildCross();
    this.setTool(this.tool);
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
    this.post = [20, 70];
    if (tool) {
      const o = toolObject(tool, { s: this.side, below: this.machine.centerHeight - this.crossTop() });
      this.post = o.userData.post;
      this.toolNode.add(o);
    }
    if (this.pose) this.setPose(this.pose);
  }

  /** Position du point piloté (repère tour : x = rayon, z). */
  setPose(p) {
    this.pose = { ...this.pose, ...p };
    const { x, z } = this.pose;
    this.toolNode.position.set(x, 0, z);
    // traînard et chariot transversal suivent le bloc porte-outil (à droite de la pointe, côté contre-pointe)
    const [pz, px] = this.post || [20, 70];
    const wx = z + pz - this.work.chuckZ, wy = this.side * (x + px);
    this.nodes.carriage.position.set(wx, 0, 0);
    this.nodes.cross.position.set(wx, wy, 0);
  }

  /** Angle de la broche (rad), autour de l'axe Z du tour. */
  setSpindle(a) { this.spindle.rotation.x = a; }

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

/** Volant : jante, moyeu et poignée ; axe le long de y, tourné vers dir (±1). */
function handwheel(r, [x, y, z], dir, material) {
  const g = new THREE.Group();
  const rim = new THREE.Mesh(new THREE.TorusGeometry(r, Math.max(2, r * 0.09), 10, 40), material);
  rim.rotation.x = Math.PI / 2;
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.25, r * 0.25, 10, 20), material);
  hub.position.y = -dir * 3;
  g.add(rim, hub);
  for (let k = 0; k < 3; k++) {
    const a = (k * 2 * Math.PI) / 3;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(r, 3, 4), material);
    sp.position.set(Math.cos(a) * r / 2, 0, Math.sin(a) * r / 2);
    sp.rotation.y = -a;
    g.add(sp);
  }
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 22, 12), mat('#1f2329'));
  handle.position.set(r * 0.8, dir * 11, 0);
  g.add(handle);
  g.position.set(x, y, z);
  return g;
}

/** Pièces par défaut. Traînard et chariot transversal dessinés autour de x = 0, y = 0 (déplacés par setPose). */
function defaultPart(id, m, ctx = {}) {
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
      // traînard : selle sur les glissières, tablier côté opérateur (-y) avec volant et levier d'embrayage
      const mt = mat(COLORS.carriage), steel = mat('#9aa1ab', { metalness: 0.6, roughness: 0.35 });
      const b2 = bw / 2;
      g.add(box(-78, 78, -b2 - 16, b2 + 16, 4, 22, mt));              // selle
      g.add(box(-52, 52, -b2 + 6, b2 - 6, 22, 28, mt));                // queue d'aronde du chariot transversal
      g.add(box(-88, 88, -b2 - 44, -b2 - 16, -125, 22, mt));           // tablier
      g.add(handwheel(28, [-45, -b2 - 44, -60], -1, steel));           // volant du traînard
      const lever = box(40, 46, -b2 - 60, -b2 - 44, -42, -36, steel);  // levier d'embrayage
      g.add(lever, box(40, 46, -b2 - 64, -b2 - 58, -52, -26, mat('#d6364f')));
      break;
    }
    case 'cross': {
      // chariot transversal + chariot supérieur ; leur dessus reste sous le mandrin (ctx.crossTop),
      // le bloc porte-outil est dessiné avec l'outil. Origine : sous le centre du bloc porte-outil.
      const ct = ctx.crossTop, cm = Math.min(ct - 8, 28 + (ct - 28) * 0.55);
      const mt = mat(COLORS.cross), steel = mat('#9aa1ab', { metalness: 0.6, roughness: 0.35 });
      const yr = (a, b) => [Math.min(s * a, s * b), Math.max(s * a, s * b)];
      // u : rayon depuis le bloc (vers l'extérieur positif, world y = s·u)
      const [y0, y1] = yr(-55, 105);
      g.add(box(-50, 50, y0, y1, 28, cm, mt));
      const [y2, y3] = yr(-38, 48);
      g.add(box(-36, 36, y2, y3, cm, ct, mat('#353c47')));
      g.add(box(-40, 40, ...yr(-42, 52), cm - 1.5, cm + 1, steel)); // plateau gradué
      // vis et volant du transversal, côté extérieur
      const [y4, y5] = yr(105, 128);
      g.add(box(-5, 5, y4, y5, (28 + cm) / 2 - 5, (28 + cm) / 2 + 5, steel));
      g.add(handwheel(20, [0, s * 128, (28 + cm) / 2], s, steel));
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

/**
 * Outil dans le repère tour, point piloté à l'origine, avec son porte-outil et le bloc de la tourelle.
 * opts : s (+1 tourelle arrière, -1 avant : le haut de la machine est y = -s… voir updateFrame),
 * below : distance entre l'axe de broche et le dessus du chariot (le bloc descend jusque-là).
 * Le corps de l'outil part vers la droite (côté contre-pointe) : la pointe et la lame restent à gauche,
 * côté mandrin. userData.post : centre du bloc [dz, dx dessiné] (après rotation du porte-outil).
 */
export function toolObject(tool, opts = {}) {
  const s = opts.s ?? -1, below = opts.below ?? 40;
  const g = new THREE.Group();
  const geo = toolGeometry({ ...tool, holderAngle: 0 });     // dessiné droit, puis tourné en bloc
  const angle = tool.type === 'drill' ? 0 : (tool.holderAngle || 0);
  const insert = mat(COLORS.insert, { metalness: 0.5, roughness: 0.35 });
  const steel = mat('#5b6472', { metalness: 0.55, roughness: 0.4 });
  const black = mat('#2a2f37', { metalness: 0.4, roughness: 0.5 });
  const sx = geo.mirrored ? -1 : 1;
  const sh = tool.shank || 16;
  const up = (v) => s * v;                    // y du repère tour pour une hauteur v au-dessus de l'axe (z vue = H + s·y)
  const yTop = sh * 0.4 + 14, yBot = -below;  // bloc de la tourelle : du chariot à un peu au-dessus de l'outil
  const rot = new THREE.Group();              // tout ce qui tourne avec le porte-outil
  const inner = new THREE.Group();
  rot.add(inner);
  g.add(rot);
  // bloc porte-outil : z de zA à zB, rayon (dessiné) de xA à xB
  const post = (zA, zB, xA, xB) => {
    const x0 = Math.min(xA, xB), x1 = Math.max(xA, xB);
    const yb = up(yBot), yt = up(yTop);
    const b = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, Math.abs(yt - yb), zB - zA), black);
    b.position.set((x0 + x1) / 2, (yb + yt) / 2, (zA + zB) / 2);
    inner.add(b);
    // vis de bridage sur le dessus
    for (const f of [0.3, 0.7]) {
      const v = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 8, 16), steel);
      v.position.set(x0 + (x1 - x0) * f, up(yTop + 4), (zA + zB) / 2);
      inner.add(v);
    }
    // embase tournante (sur le chariot)
    const base = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(x1 - x0, zB - zA) * 0.62, Math.min(x1 - x0, zB - zA) * 0.62, 6, 32), steel);
    base.position.set((x0 + x1) / 2, up(yBot + 3), (zA + zB) / 2);
    inner.add(base);
    return [(zA + zB) / 2, (x0 + x1) / 2];
  };
  let pc;
  if (tool.type === 'drill') {
    const d = geo.d, tip = geo.tipLen, L = Math.max(tip + 1, tool.fluteLen || 40);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(d / 2, d / 2, L - tip, 32), insert);
    body.rotation.x = Math.PI / 2; body.position.z = tip + (L - tip) / 2;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(d / 2, tip, 32), insert);
    cone.rotation.x = -Math.PI / 2; cone.position.z = tip / 2;
    const R = Math.max(d / 2 + 6, 12);
    const holder = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 60, 32), steel);
    holder.rotation.x = Math.PI / 2; holder.position.z = L + 30;
    inner.add(body, cone, holder);
    pc = post(L + 18, L + 58, -26, 26);
  } else {
    // plaquette (ou lame) : contour (dz, dx) extrudé de part et d'autre du plan de coupe
    const shape = new THREE.Shape(geo.outline.map(([dz, dx]) => new THREE.Vector2(sx * dx, dz)));
    const ex = new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: false });
    ex.translate(0, 0, -2);
    ex.rotateX(Math.PI / 2);                  // forme dans le plan (x, z) du repère tour
    const m = new THREE.Mesh(ex, insert);
    m.material.side = THREE.DoubleSide;
    inner.add(m);
    let zmin = Infinity, zmax = -Infinity, xmax = 0;
    for (const [dz, dx] of geo.outline) { zmin = Math.min(zmin, dz); zmax = Math.max(zmax, dz); xmax = Math.max(xmax, dx); }
    if (tool.type === 'bore' || (tool.type === 'thread' && tool.internal)) {
      // barre le long de l'axe, tenue dans un bloc loin derrière la pointe
      const barD = Math.max(4, (tool.minBore || 10) * 0.75), bx = -(xmax * 0.3 + barD / 2), len = 170;
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(barD / 2, barD / 2, len, 32), steel);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(bx, 0, zmax - 2 + len / 2);
      inner.add(bar);
      pc = post(zmax + 95, zmax + 145, bx - 26, bx + 26);
    } else {
      // corps de l'outil : part vers l'extérieur ; la plaquette (ou la lame) est sur son bord gauche
      const blade = tool.type === 'part' || tool.type === 'groove';
      const top = blade ? xmax - 1 : xmax * 0.55;
      const z0 = zmin, z1 = Math.max(zmax, zmin + sh), L = 85;
      const body = new THREE.Mesh(new THREE.BoxGeometry(L, sh * 0.8, z1 - z0), steel);
      body.position.set(sx * (top + L / 2), 0, (z0 + z1) / 2);
      inner.add(body);
      if (blade) { // lame tenue dans un bloc porte-lame
        const blk = new THREE.Mesh(new THREE.BoxGeometry(L - 25, sh * 1.1, z1 - z0 + 6), steel);
        blk.position.set(sx * (top + 25 + (L - 25) / 2), 0, (z0 + z1) / 2 + 3);
        inner.add(blk);
      }
      pc = post(z0 - 2, z0 + 40, sx * (top + 30), sx * (top + 78));
    }
  }
  // rotation du porte-outil autour du centre du bec
  const [pz, px] = geo.pivot || [0, 0];
  const pivot = [sx * px, pz];
  rot.position.set(pivot[0], 0, pivot[1]);
  inner.position.set(-pivot[0], 0, -pivot[1]);
  const phi = -sx * angle * Math.PI / 180;
  rot.rotation.y = phi;
  // centre du bloc après rotation
  const u = pc[1] - pivot[0], w = pc[0] - pivot[1];
  const cx = pivot[0] + u * Math.cos(phi) + w * Math.sin(phi), cz = pivot[1] - u * Math.sin(phi) + w * Math.cos(phi);
  g.userData.post = [cz, cx];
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
