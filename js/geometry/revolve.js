// Pièces de révolution dessinées par leur profil (sans fichier de CAO).
//
// Étages depuis la face avant : [{ d (Ø), len, ch (chanfrein 45° à l'avant de l'étage) }]
// Alésages depuis la face avant : [{ d, len }] (Ø 0 ou liste vide : pièce pleine).

/** Polygone méridien fermé [[z, r]] → maillage fermé, axe = Z. */
export function revolvePolygon(poly, segs = 96) {
  const pos = [], idx = [];
  const ring = [];
  for (const [z, r] of poly) {
    if (r < 1e-9) { ring.push({ axis: pos.length / 3 }); pos.push(0, 0, z); continue; }
    const start = pos.length / 3;
    for (let j = 0; j < segs; j++) { const a = (j / segs) * Math.PI * 2; pos.push(r * Math.cos(a), r * Math.sin(a), z); }
    ring.push({ start });
  }
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const A = ring[i], B = ring[(i + 1) % n];
    if (A.axis !== undefined && B.axis !== undefined) continue;
    for (let j = 0; j < segs; j++) {
      const j2 = (j + 1) % segs;
      if (A.axis !== undefined) idx.push(A.axis, B.start + j2, B.start + j);
      else if (B.axis !== undefined) idx.push(A.start + j, A.start + j2, B.axis);
      else idx.push(A.start + j, A.start + j2, B.start + j2, A.start + j, B.start + j2, B.start + j);
    }
  }
  // orientation : normales vers l'extérieur (volume positif)
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (v < 0) for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

/** Profil (polygone fermé) d'une pièce à étages. */
export function shaftPolygon(steps, bores = []) {
  const outer = []; // de l'avant (z = 0) vers l'arrière
  let z = 0;
  for (const s of steps) {
    const r = s.d / 2, ch = Math.min(Math.max(0, s.ch || 0), r - 0.01, s.len / 2);
    if (ch > 0) { outer.push([z, r - ch], [z - ch, r]); } else outer.push([z, r]);
    z -= s.len;
    outer.push([z, r]);
  }
  const L = -z;
  // alésages : [z avant, z fond, rayon], de l'avant vers l'arrière
  const holes = [];
  let zi = 0;
  for (const b of bores) {
    if (!(b.d > 0 && b.len > 0) || zi <= -L + 1e-9) continue;
    const ze = Math.max(-L, zi - b.len);
    holes.push([zi, ze, Math.min(b.d / 2, 1e9)]);
    zi = ze;
  }
  // polygone : extérieur de l'avant vers l'arrière, face arrière, alésage de l'arrière vers l'avant, face avant
  const poly = outer.slice();
  if (!holes.length) { poly.push([-L, 0], [0, 0]); return dedupe(poly); }
  const zDeep = holes[holes.length - 1][1];
  if (zDeep > -L + 1e-9) poly.push([-L, 0], [zDeep, 0]);
  for (let k = holes.length - 1; k >= 0; k--) { const [z0, z1, r] = holes[k]; poly.push([z1, r], [z0, r]); }
  return dedupe(poly);
}

function dedupe(poly) {
  const out = [];
  for (const p of poly) { const l = out[out.length - 1]; if (l && Math.abs(l[0] - p[0]) < 1e-9 && Math.abs(l[1] - p[1]) < 1e-9) continue; out.push(p); }
  if (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) < 1e-9 && Math.abs(out[0][1] - out[out.length - 1][1]) < 1e-9) out.pop();
  return out;
}

export const shaftMesh = (steps, bores = [], segs = 96) => revolvePolygon(shaftPolygon(steps, bores), segs);
