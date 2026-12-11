// Géométrie du tournage, dans le demi-plan méridien (z le long de l'axe, x = rayon).
//
// Profil : polyligne [[z, r], ...] triée par z croissant. Deux points au même z = marche (face plane).
// Matière extérieure : { r <= R(z) } ; matière intérieure (alésage) : { r >= Rin(z) }, traitée en
// miroir (x' = -x) pour que tous les outils soient « au-dessus » de la matière.
//
// Enveloppe d'outil : bord inférieur convexe de l'outil, [[dz, x], ...] (dz croissant), relatif au point
// piloté P (pointe théorique, coin gauche, pointe du foret…). Au-dessus de l'enveloppe : outil + porte-outil.

const EPS = 1e-7;
const D2R = Math.PI / 180;

// ------------------------------------------------------------------ profil depuis un maillage
/**
 * mesh : { positions, indices } dans le repère tour (axe = Z, x/y radiaux).
 * Retourne { outer, inner, zMin, zMax, rMax, hasBore } ; inner = rayon de l'alésage (0 = plein).
 */
export function extractProfile(mesh, quality = 'normal') {
  const P = mesh.positions, I = mesh.indices;
  const nT = I.length / 3;
  let zMin = Infinity, zMax = -Infinity;
  for (let k = 2; k < P.length; k += 3) { if (P[k] < zMin) zMin = P[k]; if (P[k] > zMax) zMax = P[k]; }
  const L = zMax - zMin;
  if (!(L > 0)) return null;
  // Triangles rangés par tranches de z
  const nb = Math.max(1, Math.min(4000, Math.round(Math.sqrt(nT) * 2)));
  const bw = L / nb;
  const bins = Array.from({ length: nb }, () => []);
  const tz0 = new Float64Array(nT), tz1 = new Float64Array(nT);
  for (let t = 0; t < nT; t++) {
    const a = P[I[3 * t] * 3 + 2], b = P[I[3 * t + 1] * 3 + 2], c = P[I[3 * t + 2] * 3 + 2];
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
    tz0[t] = lo; tz1[t] = hi;
    if (hi - lo < 1e-9) continue; // face plane perpendiculaire à l'axe : couverte par les marches
    const i0 = Math.max(0, Math.floor((lo - zMin) / bw)), i1 = Math.min(nb - 1, Math.floor((hi - zMin) / bw));
    for (let i = i0; i <= i1; i++) bins[i].push(t);
  }
  // Valeurs de z des sommets (marches et cassures exactes)
  const zs = new Set();
  for (let k = 2; k < P.length; k += 3) zs.add(Math.round(P[k] * 1e6) / 1e6);
  const vz = [...zs].sort((a, b) => a - b);
  const ca = Math.cos(0.1234567), sa = Math.sin(0.1234567); // rayon de test « irrationnel »

  function slice(z) {
    const bi = Math.min(nb - 1, Math.max(0, Math.floor((z - zMin) / bw)));
    let rOut = -1, rIn = Infinity, cross = 0;
    const pts = [];
    for (const t of bins[bi]) {
      if (z <= tz0[t] || z >= tz1[t]) continue;
      pts.length = 0;
      for (let e = 0; e < 3; e++) {
        let u = I[3 * t + e] * 3, v = I[3 * t + ((e + 1) % 3)] * 3;
        if (P[u + 2] > P[v + 2]) { const s = u; u = v; v = s; }
        const za = P[u + 2], zb = P[v + 2];
        if (z <= za || z >= zb) continue;
        const f = (z - za) / (zb - za);
        pts.push(P[u] + (P[v] - P[u]) * f, P[u + 1] + (P[v + 1] - P[u + 1]) * f);
      }
      if (pts.length < 4) continue;
      const x1 = pts[0], y1 = pts[1], x2 = pts[2], y2 = pts[3];
      const r1 = Math.hypot(x1, y1), r2 = Math.hypot(x2, y2);
      if (r1 > rOut) rOut = r1; if (r2 > rOut) rOut = r2;
      if (r1 < rIn) rIn = r1; if (r2 < rIn) rIn = r2;
      // parité des croisements d'un rayon partant de l'axe
      const ya = -x1 * sa + y1 * ca, yb = -x2 * sa + y2 * ca;
      if ((ya > 0) !== (yb > 0)) {
        const xa = x1 * ca + y1 * sa, xb = x2 * ca + y2 * sa;
        if (xa + (xb - xa) * (ya / (ya - yb)) > 0) cross++;
      }
    }
    if (rOut < 0) return null;
    return { rOut, rIn: cross % 2 ? 0 : rIn };
  }

  const step = Math.min(0.5, Math.max({ rapide: 0.1, normal: 0.04, fin: 0.02 }[quality] || 0.04, L / 4000));
  const e = Math.max(1e-5, L * 1e-6);
  const q = [];
  for (let z = zMin + step; z < zMax - step / 2; z += step) {
    // évite les z des sommets (ils sont traités par paires gauche / droite)
    const near = vz[lowerBound(vz, z - e * 2)];
    if (near !== undefined && Math.abs(near - z) < e * 2) continue;
    q.push([z, z, 0]);
  }
  for (const z of vz) {
    if (z - e > zMin) q.push([z - e, z, -1]);
    if (z + e < zMax) q.push([z + e, z, 1]);
  }
  q.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  const outer = [], inner = [];
  let hasBore = false;
  for (const [zq, zs2] of q) {
    const s = slice(zq);
    if (!s) continue;
    outer.push([zs2, s.rOut]);
    inner.push([zs2, s.rIn]);
    if (s.rIn > 1e-3) hasBore = true;
  }
  if (outer.length < 2) return null;
  // bouts : faces avant / arrière
  const o = simplify(outer, 0.002), n = simplify(inner, 0.002);
  let rMax = 0;
  for (const p of o) rMax = Math.max(rMax, p[1]);
  return { outer: o, inner: hasBore ? n : null, zMin, zMax, rMax, hasBore };
}

/** Douglas-Peucker sur l'écart en x (le profil est une fonction de z, sauf aux marches). */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  // garder les marches (z égaux)
  for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i][0] - pts[i - 1][0]) < 1e-9) keep[i] = keep[i - 1] = 1;
  const stack = [];
  let a = 0;
  for (let i = 1; i < pts.length; i++) if (keep[i]) { stack.push([a, i]); a = i; }
  while (stack.length) {
    const [i0, i1] = stack.pop();
    if (i1 - i0 < 2) continue;
    const [za, xa] = pts[i0], [zb, xb] = pts[i1];
    let worst = -1, wi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const [z, x] = pts[i];
      let d;
      if (Math.abs(zb - za) < 1e-12) d = Math.abs(z - za) * 1e3;
      else d = Math.abs(x - (xa + (xb - xa) * (z - za) / (zb - za)));
      if (d > worst) { worst = d; wi = i; }
    }
    if (worst > tol) { keep[wi] = 1; stack.push([i0, wi], [wi, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function lowerBound(arr, v, key = null) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if ((key ? arr[m][key] : arr[m]) < v) lo = m + 1; else hi = m; }
  return lo;
}
const lbZ = (pts, z) => { let lo = 0, hi = pts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m][0] < z) lo = m + 1; else hi = m; } return lo; };

/**
 * Valeur d'une polyligne en z. mode : 'max' (aux marches, la plus grande), 'min',
 * 'left' (limite à gauche), 'right' (limite à droite). Hors de la polyligne : null.
 */
export function evalAt(pts, z, mode = 'max') {
  const n = pts.length;
  if (!n || z < pts[0][0] - EPS || z > pts[n - 1][0] + EPS) return null;
  let i = lbZ(pts, z - EPS);
  // points au même z
  let j = i;
  while (j < n && Math.abs(pts[j][0] - z) <= EPS) j++;
  if (j > i) {
    if (mode === 'left') return i > 0 ? pts[i][1] : null;
    if (mode === 'right') return j < n ? pts[j - 1][1] : null;
    let v = pts[i][1];
    for (let k = i + 1; k < j; k++) v = mode === 'min' ? Math.min(v, pts[k][1]) : Math.max(v, pts[k][1]);
    return v;
  }
  if (i === 0 || i >= n) return null;
  const [za, xa] = pts[i - 1], [zb, xb] = pts[i];
  return xa + (xb - xa) * (z - za) / (zb - za);
}

// ------------------------------------------------------------------ enveloppes d'outils
/** Bord inférieur (chaîne convexe basse) d'un nuage de points [[dz, x]]. */
export function lowerHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const h = [];
  for (const q of p) {
    while (h.length >= 2) {
      const a = h[h.length - 2], b = h[h.length - 1];
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 1e-12) h.pop(); else break;
    }
    h.push(q);
  }
  // une seule valeur par dz (la plus basse) ; les bords verticaux sont implicites
  const out = [];
  for (const q of h) { if (out.length && Math.abs(out[out.length - 1][0] - q[0]) < 1e-12) continue; out.push(q); }
  return out;
}

function arc(cz, cx, r, a0, a1, stepDeg = 2) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / stepDeg));
  const pts = [];
  for (let i = 0; i <= n; i++) { const a = (a0 + (a1 - a0) * i / n) * D2R; pts.push([cz + r * Math.cos(a), cx + r * Math.sin(a)]); }
  return pts;
}

/**
 * Forme d'un outil dans le demi-plan, relative au point piloté.
 * Retourne { outline (contour fermé de la plaquette, pour l'affichage), env (enveloppe basse),
 *            side : 'ext' | 'int' | 'axis', mirrored (true : coordonnées en miroir x' = -x) }.
 */
export function toolGeometry(tool) {
  const g = baseToolGeometry(tool);
  const a = (tool.holderAngle || 0) * D2R;
  if (!a || tool.type === 'drill') return { ...g, angle: 0 };
  // porte-outil tourné d'un angle a (positif : la pointe se tourne vers le mandrin, κ effectif = κ + a),
  // autour du centre du bec : le point piloté reste la pointe théorique
  const [pz, px] = g.pivot, c = Math.cos(a), s = Math.sin(a);
  const rot = ([dz, dx]) => { const u = dz - pz, v = dx - px; return [pz + u * c + v * s, px - u * s + v * c]; };
  const outline = g.outline.map(rot);
  return { ...g, outline, env: lowerHull(outline), angle: tool.holderAngle };
}

function baseToolGeometry(tool) {
  const t = tool;
  switch (t.type) {
    case 'turn': case 'bore': {
      const r = Math.max(0, t.r || 0), k = t.kappa || 93, eps = t.insertAngle || 55;
      const psi = 180 - k - eps;              // angle de l'arête secondaire avec l'axe
      const Lc = t.edge || 11;                // longueur d'arête
      const C = [r, r];                       // centre du bec (point piloté = pointe théorique)
      const th1 = Math.atan2(-Math.cos(k * D2R), -Math.sin(k * D2R)) / D2R; // normale de l'arête principale
      let th2 = Math.atan2(-Math.cos(psi * D2R), Math.sin(psi * D2R)) / D2R;
      let a0 = (th1 + 360) % 360, a1 = (th2 + 360) % 360;
      if (a1 < a0) a1 += 360;
      const nose = r > 0 ? arc(C[0], C[1], r, a0, a1) : [[0, 0]];
      const T1 = nose[0], T2 = nose[nose.length - 1];
      const d1 = [-Math.cos(k * D2R), Math.sin(k * D2R)], d2 = [Math.cos(psi * D2R), Math.sin(psi * D2R)];
      const E1 = [T1[0] + d1[0] * Lc, T1[1] + d1[1] * Lc], E2 = [T2[0] + d2[0] * Lc, T2[1] + d2[1] * Lc];
      const outline = [E1, ...nose, E2];
      return { outline, env: lowerHull(outline), side: t.type === 'bore' ? 'int' : 'ext', mirrored: t.type === 'bore', r, pivot: C };
    }
    case 'groove': case 'part': {
      const w = Math.max(0.2, t.width || 3), rc = Math.min(w / 2, Math.max(0, t.r || 0)), H = Math.max(2, t.depth || 10);
      const pts = [[0, H], ...(rc > 0 ? arc(rc, rc, rc, 180, 270) : [[0, 0]]), ...(rc > 0 ? arc(w - rc, rc, rc, 270, 360) : [[w, 0]]), [w, H]];
      return { outline: pts, env: lowerHull(pts), side: 'ext', mirrored: false, r: rc, width: w, pivot: [rc, rc] };
    }
    case 'thread': {
      // pointe en V (point piloté = pointe), largeur de plaquette w
      const a = (t.angle || 60) / 2 * D2R, w = t.width || 6, H = (w / 2) / Math.tan(a);
      const pts = [[-w / 2, H], [0, 0], [w / 2, H]];
      const internal = t.internal === true;
      return { outline: pts, env: lowerHull(pts), side: internal ? 'int' : 'ext', mirrored: internal, r: 0, pivot: [0, 0] };
    }
    case 'drill': default: {
      const d = Math.max(0.5, t.d || 6), tipLen = (d / 2) / Math.tan(((t.angle || 118) / 2) * D2R), Lf = Math.max(tipLen + 1, t.fluteLen || 40);
      // en miroir : pointe en (0,0), le corps s'étend vers +z
      const pts = [[0, 0], [tipLen, -d / 2], [Lf, -d / 2], [Lf, 0]];
      return { outline: [[0, 0], [tipLen, d / 2], [Lf, d / 2], [Lf, -d / 2], [tipLen, -d / 2]], env: lowerHull([[0, 0], [tipLen, -d / 2], [Lf, -d / 2]]), side: 'axis', mirrored: true, r: 0, tipLen, d, pts, pivot: [0, 0] };
    }
  }
}

/** Élargit une enveloppe convexe d'une surépaisseur az (le long de l'axe) et ax (radiale). */
export function widenEnv(env, az, ax) {
  if (!(az > 0) && !(ax > 0)) return env;
  let im = 0;
  for (let i = 1; i < env.length; i++) if (env[i][1] < env[im][1]) im = i;
  const out = [];
  for (let i = 0; i <= im; i++) out.push([env[i][0] - az, env[i][1] - ax]);
  for (let i = im; i < env.length; i++) out.push([env[i][0] + az, env[i][1] - ax]);
  return out;
}

/** Valeur basse de l'enveloppe à dz (Infinity hors de l'outil). */
export function envAt(env, dz) {
  const n = env.length;
  if (dz < env[0][0] - EPS || dz > env[n - 1][0] + EPS) return Infinity;
  const i = lbZ(env, dz - EPS);
  if (i < n && Math.abs(env[i][0] - dz) <= EPS) return env[i][1];
  if (i === 0) return env[0][1];
  if (i >= n) return env[n - 1][1];
  const [za, xa] = env[i - 1], [zb, xb] = env[i];
  return xa + (xb - xa) * (dz - za) / (zb - za);
}

// ------------------------------------------------------------------ position la plus basse sans collision
/**
 * materials : polylignes de matière (repère de l'outil, miroir déjà appliqué) ; env : enveloppe.
 * drop(z) = x minimal du point piloté pour que l'outil ne pénètre aucune matière (-Infinity : rien dessous).
 */
export function createDrop(materials, env) {
  const mats = materials.filter((m) => m && m.length >= 1);
  const dzL = env[0][0], dzR = env[env.length - 1][0];
  return function drop(z) {
    let best = -Infinity;
    for (const M of mats) {
      const n = M.length;
      // sommets de matière sous l'outil (strictement : un contact au bord n'est pas une collision)
      let i = lbZ(M, z + dzL + 1e-6);
      for (; i < n && M[i][0] < z + dzR - 1e-6; i++) {
        const v = M[i][1] - envAt(env, M[i][0] - z);
        if (v > best) best = v;
      }
      // sommets de l'outil au-dessus de la matière
      const z0 = M[0][0], z1 = M[n - 1][0];
      for (let k = 0; k < env.length; k++) {
        const zz = z + env[k][0];
        if (zz < z0 - EPS || zz > z1 + EPS) continue;
        const mode = k === 0 ? 'right' : k === env.length - 1 ? 'left' : 'max';
        if ((mode === 'right' && zz >= z1 - 1e-6) || (mode === 'left' && zz <= z0 + 1e-6)) continue;
        const r = evalAt(M, zz, mode);
        if (r === null) continue;
        const v = r - env[k][1];
        if (v > best) best = v;
      }
    }
    return best;
  };
}

/**
 * Chemin x(z) = max(floor, drop(z)) de zA vers zB (zA > zB en général), échantillonné finement
 * avec raffinement aux cassures. Retourne [[z, x], ...].
 */
export function followCurve(f, zA, zB, tol = 0.002, step = 0.1) {
  const dir = zB < zA ? -1 : 1;
  const n = Math.max(1, Math.ceil(Math.abs(zB - zA) / step));
  const pts = [];
  const push = (z, x) => pts.push([z, x]);
  let za = zA, xa = f(zA);
  push(za, xa);
  for (let i = 1; i <= n; i++) {
    const zb = i === n ? zB : zA + dir * step * i, xb = f(zb);
    refine(za, xa, zb, xb, 0);
    push(zb, xb);
    za = zb; xa = xb;
  }
  function refine(z0, x0, z1, x1, depth) {
    if (depth > 18) return;
    const zm = (z0 + z1) / 2, xm = f(zm);
    const lin = (x0 + x1) / 2;
    if (Math.abs(xm - lin) <= tol && depth > 0) {
      // contrôle aux quarts pour les petites bosses
      const zq = z0 + (z1 - z0) / 4, zq2 = z0 + 3 * (z1 - z0) / 4;
      if (Math.abs(f(zq) - (x0 + (x1 - x0) / 4)) <= tol && Math.abs(f(zq2) - (x0 + 3 * (x1 - x0) / 4)) <= tol) return;
    }
    if (Math.abs(z1 - z0) < 2e-5) return; // saut vertical : les deux points suffisent
    refine(z0, x0, zm, xm, depth + 1);
    push(zm, xm);
    refine(zm, xm, z1, x1, depth + 1);
  }
  return simplify(pts.map(([z, x]) => [z, x]).sort((a, b) => dir < 0 ? b[0] - a[0] : a[0] - b[0]), tol / 4);
}

/** Bissection : z dans [a, b] où pred passe de vrai (en a) à faux. */
export function bisect(pred, a, b, it = 40) {
  for (let i = 0; i < it; i++) { const m = (a + b) / 2; if (pred(m)) a = m; else b = m; }
  return (a + b) / 2;
}

/** Profil prolongé : la pièce, la zone de tronçonnage (même rayon) et le reste du brut (gardé). */
export function materialsFor(setup, side, extra = {}) {
  const p = setup.profile;
  const L = setup.length, gap = setup.stock.gap;
  if (side === 'ext') {
    const out = p.outer.slice();
    const rBack = out[0][1];
    const ext = [[-L - gap, rBack], ...out];
    const keep = [[setup.chuckZ - 200, setup.stock.r], [-L - gap, setup.stock.r]];
    const list = [ext, keep];
    if (extra.chuck !== false) list.push(setup.jawProfile);
    return list;
  }
  // intérieur (miroir) : x' = -Rin
  const inner = p.inner || p.outer.map(([z]) => [z, 0]);
  const rBack = inner[0][1];
  const ext = [[-L - gap, -rBack], ...inner.map(([z, r]) => [z, -r])];
  const keep = [[setup.chuckZ - 200, 0], [-L - gap, 0]];
  return [ext, keep];
}
