// Matière au tour : une colonne par tranche de z, avec le rayon extérieur (rOut) et le rayon de l'alésage (rIn).
// Colonne vide : rOut <= rIn. Sert au calcul (reprise sur la matière restante) et à la simulation.
import { lowerHull } from './lathe.js';

/** Colonnes couvrant le brut, de l'arrière (dans les mors) à l'avant. */
export function createColumns(setup, res = null) {
  const S = setup.stock;
  const z0 = S.back, z1 = S.front;
  const len = z1 - z0;
  const r = res || Math.min(0.1, Math.max(0.01, len / 6000));
  const n = Math.max(1, Math.ceil(len / r));
  const rOut = new Float32Array(n).fill(S.r);
  const rIn = new Float32Array(n).fill(S.bore / 2);
  return { z0, res: r, n, rOut, rIn };
}

export const cloneColumns = (c) => ({ ...c, rOut: Float32Array.from(c.rOut), rIn: Float32Array.from(c.rIn) });
export const colZ = (c, i) => c.z0 + (i + 0.5) * c.res;

/** Plus grand rayon extérieur de la matière entre z0 et z1. */
export function maxOut(c, za, zb) {
  const i0 = Math.max(0, Math.floor((Math.min(za, zb) - c.z0) / c.res)), i1 = Math.min(c.n - 1, Math.floor((Math.max(za, zb) - c.z0) / c.res));
  let m = 0;
  for (let i = i0; i <= i1; i++) if (c.rOut[i] > c.rIn[i] + 1e-5 && c.rOut[i] > m) m = c.rOut[i];
  return m;
}
/** z de la face avant de la matière. */
export function frontOf(c) {
  for (let i = c.n - 1; i >= 0; i--) if (c.rOut[i] - c.rIn[i] > 1e-4) return c.z0 + (i + 1) * c.res;
  return c.z0;
}
/** Rayon du trou à l'avant (0 : plein). */
export function holeRadius(c, zFront) {
  const i = Math.min(c.n - 1, Math.max(0, Math.floor((zFront - 0.3 - c.z0) / c.res)));
  return c.rIn[i];
}
/** z du fond d'un trou de rayon au moins r, depuis l'avant. */
export function holeDepth(c, r) {
  let z = c.z0 + c.n * c.res;
  for (let i = c.n - 1; i >= 0; i--) {
    if (c.rOut[i] - c.rIn[i] <= 1e-4) continue;
    if (c.rIn[i] < r) break;
    z = c.z0 + i * c.res;
  }
  return z;
}

/**
 * Enlève la matière balayée par l'outil (enveloppe env, miroir pour l'intérieur) le long de A → B.
 * Retourne l'épaisseur maximale enlevée (0 : rien touché).
 */
export function stamp(c, env, mirrored, A, B) {
  const ax = mirrored ? -A.x : A.x, bx = mirrored ? -B.x : B.x;
  const pts = [];
  for (const [dz, x] of env) { pts.push([A.z + dz, ax + x]); pts.push([B.z + dz, bx + x]); }
  const hull = lowerHull(pts);
  const zmin = hull[0][0], zmax = hull[hull.length - 1][0];
  let i0 = Math.max(0, Math.ceil((zmin - c.z0) / c.res - 0.5)), i1 = Math.min(c.n - 1, Math.floor((zmax - c.z0) / c.res - 0.5));
  let removed = 0, k = 0;
  for (let i = i0; i <= i1; i++) {
    const z = c.z0 + (i + 0.5) * c.res;
    while (k < hull.length - 2 && hull[k + 1][0] < z) k++;
    const [za, xa] = hull[k], [zb, xb] = hull[k + 1] || hull[k];
    const v = zb > za ? xa + (xb - xa) * (z - za) / (zb - za) : Math.min(xa, xb);
    const o = c.rOut[i], n = c.rIn[i];
    if (o - n <= 1e-6) continue;
    if (!mirrored) {
      if (v < o - 1e-6) { removed = Math.max(removed, o - Math.max(v, n)); c.rOut[i] = Math.max(v, n); }
    } else {
      const u = -v;
      if (u > n + 1e-6) { removed = Math.max(removed, Math.min(u, o) - n); c.rIn[i] = Math.min(u, o); }
    }
  }
  return removed;
}
