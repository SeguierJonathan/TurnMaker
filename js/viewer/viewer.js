// Vue 3D (three.js) : affichage des pièces, sélection à la souris, aperçu des plans de coupe.
// Convention : Z vers le haut, unités en mm.
import * as THREE from 'three';
import { settings } from '../core/settings.js';
import { OrbitControls } from '../../vendor/three/addons/OrbitControls.js';
import { toCreasedNormals } from '../../vendor/three/addons/BufferGeometryUtils.js';

const ACCENT = new THREE.Color('#ff7a1a');
// Couleurs de la scène selon le thème de l'interface
const THEMES = {
  light: { bg: '#e9ecf1', gridMajor: 0xbfc6d1, gridMinor: 0xd7dce4, edge: 0x2a2f38, edgeOpacity: 0.35, ground: 0x9aa3b0 },
  dark: { bg: '#0d0f13', gridMajor: 0x2a3040, gridMinor: 0x1a1e27, edge: 0x0b0d10, edgeOpacity: 0.55, ground: 0x1a1d24 },
};
const MAX_EDGE_TRIS = 400000;

export class Viewer {
  constructor(container) {
    this.container = container;
    this.items = new Map(); // id -> { mesh, edges, meshRef, color }
    this.onPick = null;
    this.wireframe = false;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.theme = THEMES[document.documentElement.dataset.theme] || THEMES.light;
    this.renderer.setClearColor(this.theme.bg);
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Deux caméras : perspective et parallèle (orthographique), une seule active à la fois
    this.persp = new THREE.PerspectiveCamera(40, 1, 1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    for (const cam of [this.persp, this.ortho]) { cam.up.set(0, 0, 1); cam.position.set(600, -900, 600); }
    this.orthoHalf = 500;   // demi-hauteur visible en vue parallèle (zoom = 1)
    this.camera = this.persp;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;

    // Éclairage : lumière ambiante + lumière attachée à la caméra (le modèle reste lisible sous tous les angles)
    this.hemi = new THREE.HemisphereLight(0xdfe6f0, this.theme.ground, 1.1);
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(0.5, 0.8, 1);
    this.camera.add(key);
    this.scene.add(this.camera);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.helpers = new THREE.Group();
    this.scene.add(this.helpers);
    this.planes = new THREE.Group();
    this.scene.add(this.planes);
    this.tubes = new THREE.Group(); // tubes de carbone (clés d'aile)
    this.scene.add(this.tubes);
    this.buildGrid(2000);
    this.buildAxesGizmo();
    this.viewMode = 'piece';
    this.buildViewCube();
    settings.addEventListener('change', (e) => { if (e.detail.key === 'floorGrid' && this.grid) this.grid.visible = !!e.detail.value; });

    this.raycaster = new THREE.Raycaster();
    this.bindPointer();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    const loop = () => {
      // Vue masquée (autre page) : rien à dessiner
      if (this.container.offsetParent) {
        this.stepAnimation();
        this.controls.update();
        this.render();
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  // ------------------------------------------------------------------ scène
  buildGrid(size) {
    if (this.grid) { this.helpers.remove(this.grid); this.grid.geometry.dispose(); }
    const step = niceStep(size / 20);
    const half = Math.ceil(size / 2 / step) * step;
    const divisions = Math.round((half * 2) / step);
    const grid = new THREE.GridHelper(half * 2, divisions, this.theme.gridMajor, this.theme.gridMinor);
    grid.rotation.x = Math.PI / 2;
    grid.material.depthWrite = false;
    grid.visible = settings.get('floorGrid') !== false;
    this.grid = grid;
    this.gridSize = size;
    this.gridStep = step;
    this.helpers.add(grid);
  }

  buildAxesGizmo() {
    this.gizmoScene = new THREE.Scene();
    this.gizmoCamera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
    this.gizmoCamera.up.set(0, 0, 1);
    const axes = [
      ['X', new THREE.Vector3(1, 0, 0), '#f7768e'],
      ['Y', new THREE.Vector3(0, 1, 0), '#9ece6a'],
      ['Z', new THREE.Vector3(0, 0, 1), '#7aa2f7'],
    ];
    for (const [label, dir, color] of axes) {
      const mat = new THREE.LineBasicMaterial({ color });
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), dir.clone().multiplyScalar(1)]);
      this.gizmoScene.add(new THREE.Line(geo, mat));
      const sprite = makeLabel(label, color);
      sprite.position.copy(dir.clone().multiplyScalar(1.3));
      sprite.scale.set(0.45, 0.45, 1);
      this.gizmoScene.add(sprite);
    }
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.aspect = w / h;
    this.updateProjection();
  }

  /** Met à jour le cadrage des deux caméras (proportions de la vue, demi-hauteur en parallèle). */
  updateProjection() {
    const a = this.aspect || 1;
    this.persp.aspect = a;
    this.persp.updateProjectionMatrix();
    const o = this.ortho, hh = this.orthoHalf;
    o.left = -hh * a; o.right = hh * a; o.top = hh; o.bottom = -hh;
    o.updateProjectionMatrix();
  }

  get projection() { return this.camera === this.ortho ? 'ortho' : 'perspective'; }

  /** Bascule perspective / parallèle en gardant le même point de vue et la même taille apparente. */
  setProjection(mode) {
    const next = mode === 'ortho' ? this.ortho : this.persp;
    if (next === this.camera) return;
    const prev = this.camera;
    const target = this.controls.target;
    const dist = prev.position.distanceTo(target);
    const tan = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    if (next === this.ortho) {
      this.orthoHalf = dist * tan;
      next.zoom = 1;
    } else {
      // Taille apparente en parallèle -> distance équivalente en perspective
      const half = this.orthoHalf / prev.zoom;
      const dir = new THREE.Vector3().subVectors(prev.position, target).normalize();
      prev.position.copy(target.clone().add(dir.multiplyScalar(half / tan)));
    }
    next.position.copy(prev.position);
    next.quaternion.copy(prev.quaternion);
    next.up.copy(prev.up);
    // La lumière principale suit la caméra active
    for (const ch of [...prev.children]) next.add(ch);
    this.scene.remove(prev);
    this.scene.add(next);
    this.camera = next;
    this.controls.object = next;
    this.updateProjection();
    this.controls.update();
  }

  render() {
    const r = this.renderer;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    r.setViewport(0, 0, w, h);
    r.setScissorTest(false);
    r.clear();
    r.render(this.scene, this.camera);
    // Gizmo des axes en bas à gauche
    const s = 96;
    r.clearDepth();
    r.setScissorTest(true);
    r.setScissor(12, 12, s, s);
    r.setViewport(12, 12, s, s);
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    this.gizmoCamera.position.copy(dir.multiplyScalar(5));
    this.gizmoCamera.quaternion.copy(this.camera.quaternion);
    r.render(this.gizmoScene, this.gizmoCamera);
    // Cube de vues en haut à droite (repère WebGL : origine en bas à gauche)
    if (this.cube) {
      const c = this.cubeRect(), y = h - c.y - c.s;
      r.clearDepth();
      r.setScissor(c.x, y, c.s, c.s);
      r.setViewport(c.x, y, c.s, c.s);
      const d = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
      this.cubeCamera.position.copy(d.multiplyScalar(5));
      this.cubeCamera.quaternion.copy(this.camera.quaternion);
      r.render(this.cubeScene, this.cubeCamera);
    }
    r.setScissorTest(false);
  }

  // ------------------------------------------------------------------ pièces
  /** Synchronise la scène avec la liste de pièces du store. */
  /** colorOf(p) : couleur affichée (par défaut celle de la pièce, ou celle de son groupe). */
  sync(pieces, selection, colorOf = (p) => p.color) {
    const seen = new Set();
    for (const p of pieces) {
      seen.add(p.id);
      let it = this.items.get(p.id);
      if (it && it.meshRef !== p.mesh) { this.disposeItem(it); it = null; this.items.delete(p.id); }
      if (!it) {
        it = this.createItem(p);
        this.items.set(p.id, it);
      }
      const color = colorOf(p);
      if (it.color !== color) { it.mesh.material.color.set(color); it.color = color; }
      it.mesh.visible = p.visible;
      if (it.edges) it.edges.visible = p.visible;
      this.applySelectionStyle(it, selection.has(p.id));
    }
    for (const [id, it] of this.items) if (!seen.has(id)) { this.disposeItem(it); this.items.delete(id); }
  }

  createItem(p) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p.mesh.positions), 3));
    g.setIndex(new THREE.BufferAttribute(p.mesh.indices, 1));
    const display = toCreasedNormals(g, (35 * Math.PI) / 180);
    display.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
      color: p.color, roughness: 0.65, metalness: 0.05, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, wireframe: this.wireframe,
    });
    const mesh = new THREE.Mesh(display, mat);
    mesh.userData.pieceId = p.id;
    this.world.add(mesh);

    let edges = null;
    if (p.mesh.indices.length / 3 <= MAX_EDGE_TRIS) {
      const eg = new THREE.EdgesGeometry(g, 30);
      edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: this.theme.edge, transparent: true, opacity: this.theme.edgeOpacity }));
      this.world.add(edges);
    }
    g.dispose();
    return { mesh, edges, meshRef: p.mesh, color: p.color };
  }

  applySelectionStyle(it, selected) {
    it.selected = selected;
    const m = it.mesh.material;
    m.emissive.copy(selected ? ACCENT : new THREE.Color(0));
    m.emissiveIntensity = selected ? 0.28 : 0;
    if (it.edges) {
      it.edges.material.color.set(selected ? ACCENT : this.theme.edge);
      it.edges.material.opacity = selected ? 0.95 : this.theme.edgeOpacity;
    }
  }

  disposeItem(it) {
    this.world.remove(it.mesh);
    it.mesh.geometry.dispose();
    it.mesh.material.dispose();
    if (it.edges) { this.world.remove(it.edges); it.edges.geometry.dispose(); it.edges.material.dispose(); }
  }

  /** Change les couleurs de la scène : 'light' ou 'dark'. */
  setTheme(name) {
    this.theme = THEMES[name] || THEMES.light;
    this.renderer.setClearColor(this.theme.bg);
    this.hemi.groundColor.set(this.theme.ground);
    const g = this.grid;
    this.buildGrid(this.gridSize || 2000);
    if (g) this.grid.position.copy(g.position);
    for (const it of this.items.values()) this.applySelectionStyle(it, it.selected);
    this.buildViewCube();
  }

  setWireframe(on) {
    this.wireframe = on;
    for (const it of this.items.values()) it.mesh.material.wireframe = on;
  }

  // ------------------------------------------------------------------ plans de coupe
  /** planes : [{ normal:[x,y,z], point:[x,y,z], size }] */
  showPlanes(planes) {
    this.clearPlanes();
    for (const pl of planes) {
      const n = new THREE.Vector3(...pl.normal).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      const geo = new THREE.PlaneGeometry(pl.size, pl.size);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: ACCENT, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
      }));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: ACCENT }));
      for (const o of [fill, edge]) {
        o.quaternion.copy(q);
        o.position.set(...pl.point);
        o.renderOrder = 10;
        this.planes.add(o);
      }
    }
  }

  /** Cylindres visibles à travers les pièces : [{ a, b, r, color, opacity }] (extrémités en mm). */
  setTubes(list) {
    for (const o of [...this.tubes.children]) { this.tubes.remove(o); o.geometry.dispose(); o.material.dispose(); }
    for (const t of list) {
      const A = new THREE.Vector3(...t.a), B = new THREE.Vector3(...t.b);
      const len = A.distanceTo(B);
      if (len < 1e-6) continue;
      const Y = B.clone().sub(A).normalize();
      // Clé carrée / rectangulaire : boîte de largeur w et de hauteur h (direction `up`) ; sinon cylindre de rayon r
      const up = t.up ? new THREE.Vector3(...t.up) : null;
      const Z = up ? up.sub(Y.clone().multiplyScalar(up.dot(Y))) : null;
      const rect = t.w && t.h && Z && Z.lengthSq() > 1e-9;
      const mesh = new THREE.Mesh(
        rect ? new THREE.BoxGeometry(t.w, len, t.h) : new THREE.CylinderGeometry(t.r, t.r, len, 28, 1),
        new THREE.MeshStandardMaterial({ color: t.color, roughness: 0.4, metalness: 0.3, transparent: true, opacity: t.opacity ?? 0.85, depthTest: false }));
      mesh.position.copy(A).add(B).multiplyScalar(0.5);
      if (rect) {
        Z.normalize();
        const X = new THREE.Vector3().crossVectors(Y, Z);
        mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
      } else mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), Y);
      mesh.renderOrder = 8;
      this.tubes.add(mesh);
    }
  }

  clearPlanes() {
    for (const o of [...this.planes.children]) {
      this.planes.remove(o);
      o.geometry.dispose();
      o.material.dispose();
    }
  }

  // ------------------------------------------------------------------ caméra
  /** bounds : { min, max } en mm. */
  /** gridBounds : boîte pour dimensionner la grille (par défaut celle cadrée). */
  fit(bounds, viewDir, gridBounds = bounds) {
    if (!bounds) return;
    const center = new THREE.Vector3(...bounds.center);
    const radius = Math.max(1, 0.5 * Math.hypot(...bounds.size));
    const dir = viewDir ? new THREE.Vector3(...viewDir).normalize()
      : new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * 1.1;
    this.controls.target.copy(center);
    this.camera.position.copy(center.clone().add(dir.multiplyScalar(dist)));
    this.persp.near = Math.max(0.1, dist / 1000);
    this.persp.far = dist * 100;
    // Vue parallèle : dézoomer ne recule pas la caméra ; un plan proche négatif évite de couper
    // ce qui se trouve entre la caméra et la cible (châssis, table…)
    this.ortho.near = -dist * 100;
    this.ortho.far = dist * 100;
    this.orthoHalf = radius * 1.1;
    this.ortho.zoom = 1;
    this.updateProjection();
    // Grille dimensionnée sur le modèle
    const gb = gridBounds;
    const gc = gb.center || gb.min.map((v, k) => (v + gb.max[k]) / 2);
    const extent = Math.max(gb.size[0], gb.size[1], 100) * 2.5;
    this.buildGrid(extent);
    // Centrée sur ce qui est cadré (machine, pièce) : pas d'arrondi au pas, sinon jusqu'à un demi-pas de décalage
    this.grid.position.set(gc[0], gc[1], gb.min[2]);
  }

  /** État de la caméra, pour l'enregistrer dans le projet. */
  getCameraState() {
    return { position: this.camera.position.toArray(), target: this.controls.target.toArray() };
  }

  setCameraState(s, bounds) {
    if (!s || !s.position || !s.target) return this.fit(bounds);
    if (bounds) this.fit(bounds); // grille et plans de clipping adaptés au modèle
    this.camera.up.set(0, 0, 1);
    this.camera.position.fromArray(s.position);
    this.controls.target.fromArray(s.target);
    this.controls.update();
  }

  /**
   * 'piece' (Préparation) : face = côté -Y de la pièce, droite = +X.
   * 'machine' : face = devant la machine (côté +X, on voit les deux tours, tour droite à droite), droite = côté de la tour droite (+Y).
   */
  setViewMode(mode) {
    this.viewMode = mode;
    this.buildViewCube();
  }

  /** Direction (depuis la cible vers la caméra) d'une vue nommée. */
  viewDir(name) {
    const m = this.viewMode === 'machine';
    const dirs = m
      ? { iso: [1, -1.4, 0.9], isoh: [0.75, -1.1, 1.5], face: [1, 0, 0], arriere: [-1, 0, 0], droite: [0, 1, 0], gauche: [0, -1, 0], dessus: [0, 0, 1], dessous: [0, 0, -1] }
      : { iso: [1, -1.4, 0.9], isoh: [0.75, -1.1, 1.5], face: [0, -1, 0], arriere: [0, 1, 0], droite: [1, 0, 0], gauche: [-1, 0, 0], dessus: [0, 0, 1], dessous: [0, 0, -1] };
    return this.tiltVertical(dirs[name] || dirs.iso);
  }

  /** Vue de dessus / dessous : très légère inclinaison vers la face, pour que la face soit en bas de l'écran. */
  tiltVertical(d) {
    if (Math.abs(d[0]) > 1e-9 || Math.abs(d[1]) > 1e-9) return d;
    const f = this.viewMode === 'machine' ? [1, 0] : [0, -1];
    return [f[0] * 1e-3, f[1] * 1e-3, d[2]];
  }

  setView(name, bounds, gridBounds = bounds) {
    this.anim = null;
    this.camera.up.set(0, 0, 1);
    this.fit(bounds, this.viewDir(name), gridBounds);
  }

  /** Tourne la caméra autour de la cible jusqu'à la direction `dir` (animation courte), sans changer le zoom. */
  orientTo(dir) {
    const t = this.controls.target;
    const from = new THREE.Vector3().subVectors(this.camera.position, t);
    const dist = from.length();
    const to = new THREE.Vector3(...this.tiltVertical(dir)).normalize();
    this.anim = { from: from.normalize(), to, dist, start: performance.now(), dur: 350 };
  }

  stepAnimation() {
    const a = this.anim;
    if (!a) return;
    let k = Math.min(1, (performance.now() - a.start) / a.dur);
    k = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    // Interpolation sphérique entre les deux directions
    const dot = THREE.MathUtils.clamp(a.from.dot(a.to), -1, 1);
    const ang = Math.acos(dot);
    let v;
    if (ang < 1e-6) v = a.to.clone();
    else if (Math.PI - ang < 1e-3) {
      // Directions opposées : on passe par le dessus
      const mid = new THREE.Vector3(0, 0, 1);
      if (Math.abs(a.from.z) > 0.9) mid.set(this.viewMode === 'machine' ? 1 : 0, this.viewMode === 'machine' ? 0 : -1, 0);
      v = k < 0.5 ? a.from.clone().lerp(mid, k * 2) : mid.clone().lerp(a.to, (k - 0.5) * 2);
    } else {
      const s = Math.sin(ang);
      v = a.from.clone().multiplyScalar(Math.sin((1 - k) * ang) / s).add(a.to.clone().multiplyScalar(Math.sin(k * ang) / s));
    }
    v.normalize();
    // Évite la verticale exacte pendant le mouvement (orientation indéfinie autour de Z)
    if (Math.hypot(v.x, v.y) < 1e-3) { const tv = this.tiltVertical([0, 0, Math.sign(v.z) || 1]); v.set(...tv).normalize(); }
    this.camera.position.copy(this.controls.target).add(v.multiplyScalar(a.dist));
    if (k >= 1) this.anim = null;
  }

  // ------------------------------------------------------------------ cube de vues (en haut à droite)
  buildViewCube() {
    if (this.cube) { for (const m of this.cube.material) { m.map.dispose(); m.dispose(); } this.cube.geometry.dispose(); }
    this.cubeScene = this.cubeScene || new THREE.Scene();
    this.cubeScene.clear();
    const machine = this.viewMode === 'machine';
    // Libellés des faces du monde : +X, -X, +Y, -Y, +Z, -Z
    const L = machine
      ? { px: 'FACE', nx: 'ARRIÈRE', py: 'DROITE', ny: 'GAUCHE', pz: 'DESSUS', nz: 'DESSOUS' }
      : { px: 'DROITE', nx: 'GAUCHE', py: 'ARRIÈRE', ny: 'FACE', pz: 'DESSUS', nz: 'DESSOUS' };
    // Ordre des matériaux de BoxGeometry : +x, -x, +y, -y, +z, -z (géométrie). Le cube est tourné de 90° autour de X
    // pour que le haut des textes suive Z : géométrie +y -> monde +Z, +z -> monde -Y, -z -> monde +Y, -y -> monde -Z.
    const faces = [L.px, L.nx, L.pz, L.nz, L.ny, L.py];
    // Dessus / dessous en mode machine : texte tourné pour être lisible avec la face avant en bas de l'écran
    const rot = machine ? [0, 0, -Math.PI / 2, Math.PI / 2, 0, 0] : [0, 0, 0, 0, 0, 0];
    const dark = this.theme === THEMES.dark;
    const mats = faces.map((txt, i) => new THREE.MeshLambertMaterial({ map: cubeFaceTexture(txt, dark, rot[i]) }));
    // Cube aux arêtes arrondies : les arrondis prennent la lumière et dessinent le contour
    const cube = new THREE.Mesh(roundedBoxGeometry(CUBE_ROUND, 40), mats);
    cube.rotation.x = Math.PI / 2;
    this.cubeScene.add(cube);
    // Éclairage doux venant de la caméra du cube
    if (!this.cubeCamera) {
      this.cubeCamera = new THREE.OrthographicCamera(-0.8, 0.8, 0.8, -0.8, 0.1, 10);
      const sun = new THREE.DirectionalLight(0xffffff, 1.3);
      sun.position.set(-0.4, 0.6, 1);
      this.cubeCamera.add(sun);
    }
    this.cubeScene.add(this.cubeCamera);
    this.cubeScene.add(new THREE.AmbientLight(0xffffff, 1.9));
    // Repère de survol : petit disque sur la zone visée (face, arête ou coin)
    this.cubeHover = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), new THREE.MeshBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.9 }));
    this.cubeHover.visible = false;
    this.cubeScene.add(this.cubeHover);
    this.cube = cube;
  }

  /** Zone du cube dans le canevas (pixels CSS, origine en haut à gauche). */
  cubeRect() {
    const s = 120, w = this.container.clientWidth;
    return { x: w - s - 12, y: 58, s };
  }

  /** Direction visée sur le cube sous la souris (face, arête ou coin), ou null. */
  cubePick(clientX, clientY) {
    if (!this.cube) return null;
    const el = this.renderer.domElement.getBoundingClientRect();
    const r = this.cubeRect();
    const px = clientX - el.left - r.x, py = clientY - el.top - r.y;
    if (px < 0 || py < 0 || px > r.s || py > r.s) return null;
    const ndc = new THREE.Vector2((px / r.s) * 2 - 1, -(py / r.s) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.cubeCamera);
    const hit = this.raycaster.intersectObject(this.cube, false)[0];
    if (!hit) return { inside: true, dir: null };
    const p = hit.point;
    const dir = [p.x, p.y, p.z].map((c) => (Math.abs(c) > 0.3 ? Math.sign(c) : 0));
    // Repère posé sur la surface arrondie (centre de face, milieu d'arête ou coin)
    const n = Math.hypot(...dir) || 1;
    return { inside: true, dir, point: dir.map((c) => c * (0.5 - CUBE_ROUND) + (c / n) * CUBE_ROUND) };
  }

  // ------------------------------------------------------------------ sélection
  bindPointer() {
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, button: e.button }; this.anim = null; });
    // Survol du cube de vues : repère sur la face, l'arête ou le coin visé
    el.addEventListener('pointermove', (e) => {
      if (!this.cubeHover) return;
      const pick = this.cubePick(e.clientX, e.clientY);
      const on = !!(pick && pick.dir);
      this.cubeHover.visible = on;
      if (on) this.cubeHover.position.set(...pick.point);
      el.style.cursor = on ? 'pointer' : '';
    });
    // Double-clic sur le cube : vue opposée à celle cliquée (le cube a tourné entre les deux clics : on garde le premier)
    el.addEventListener('dblclick', () => {
      const c = this.lastCube;
      if (!c || performance.now() - c.t > 600) return;
      this.lastCube = null;
      this.orientTo(c.dir.map((v) => -v));
    });
    el.addEventListener('pointerleave', () => { if (this.cubeHover) this.cubeHover.visible = false; el.style.cursor = ''; });
    el.addEventListener('pointerup', (e) => {
      if (!down || down.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 4) return;
      // Clic sur le cube : vue correspondante (face, arête ou coin)
      const pick = this.cubePick(e.clientX, e.clientY);
      if (pick) { if (pick.dir) { this.orientTo(pick.dir); this.lastCube = { dir: pick.dir, t: performance.now() }; } return; }
      if (!this.onPick) return;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.camera);
      const targets = [...this.items.values()].filter((it) => it.mesh.visible).map((it) => it.mesh);
      const hit = this.raycaster.intersectObjects(targets, false)[0];
      this.onPick(hit ? hit.object.userData.pieceId : null, e);
    });
  }
}

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const CUBE_ROUND = 0.14; // rayon des arrondis du cube de vues (cube de côté 1)

/**
 * Cube de côté 1 aux arêtes arrondies (rayon r), mêmes faces, groupes et coordonnées de texture que BoxGeometry.
 * Chaque sommet est ramené dans le cube intérieur (demi-côté 0,5 - r) puis repoussé de r : arêtes et coins en quart de cylindre / de sphère.
 */
function roundedBoxGeometry(r, seg) {
  const g = new THREE.BoxGeometry(1, 1, 1, seg, seg, seg);
  const pos = g.attributes.position, nor = g.attributes.normal;
  const h = 0.5 - r, p = new THREE.Vector3(), q = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    q.set(THREE.MathUtils.clamp(p.x, -h, h), THREE.MathUtils.clamp(p.y, -h, h), THREE.MathUtils.clamp(p.z, -h, h));
    const n = p.clone().sub(q).normalize();
    pos.setXYZ(i, q.x + n.x * r, q.y + n.y * r, q.z + n.z * r);
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  return g;
}

/** Face du cube de vues : fond clair, libellé centré (rot : rotation du texte en radians, sens horaire). */
function cubeFaceTexture(text, dark, rot = 0) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = dark ? '#252a33' : '#f4f6f9';
  ctx.fillRect(0, 0, 128, 128);
  ctx.translate(64, 64);
  ctx.rotate(rot);
  ctx.fillStyle = dark ? '#d5dae3' : '#3a414d';
  const size = text.length > 6 ? 19 : 23;
  ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeLabel(text, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = color;
  ctx.font = '600 40px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
}
