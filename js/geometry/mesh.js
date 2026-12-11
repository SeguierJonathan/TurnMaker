// Utilitaires de maillage triangulaire indexé.
// Format interne : { positions: Float64Array (x,y,z...), indices: Uint32Array (a,b,c...) }

export function createMesh(positions, indices) {
  return {
    positions: positions instanceof Float64Array ? positions : Float64Array.from(positions),
    indices: indices instanceof Uint32Array ? indices : Uint32Array.from(indices),
  };
}

export function vertexCount(mesh) { return mesh.positions.length / 3; }
export function triangleCount(mesh) { return mesh.indices.length / 3; }

/** Fusionne les sommets confondus (tolérance absolue en mm) et supprime les triangles dégénérés. */
export function weldMesh(mesh, tolerance = 1e-4) {
  const { positions, indices } = mesh;
  const inv = 1 / tolerance;
  const map = new Map();
  const remap = new Uint32Array(positions.length / 3);
  const out = [];
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = Math.round(x * inv) + '_' + Math.round(y * inv) + '_' + Math.round(z * inv);
    let id = map.get(key);
    if (id === undefined) {
      id = out.length / 3;
      map.set(key, id);
      out.push(x, y, z);
    }
    remap[i] = id;
  }
  const idx = [];
  for (let t = 0; t < indices.length; t += 3) {
    const a = remap[indices[t]], b = remap[indices[t + 1]], c = remap[indices[t + 2]];
    if (a !== b && b !== c && a !== c) idx.push(a, b, c);
  }
  return createMesh(out, idx);
}

/** Concatène plusieurs maillages en un seul. */
export function mergeMeshes(meshes) {
  let nv = 0, ni = 0;
  for (const m of meshes) { nv += m.positions.length; ni += m.indices.length; }
  const positions = new Float64Array(nv);
  const indices = new Uint32Array(ni);
  let pv = 0, pi = 0;
  for (const m of meshes) {
    positions.set(m.positions, pv);
    const offset = pv / 3;
    for (let i = 0; i < m.indices.length; i++) indices[pi + i] = m.indices[i] + offset;
    pv += m.positions.length;
    pi += m.indices.length;
  }
  return { positions, indices };
}

export function computeBounds(mesh) {
  const p = mesh.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  if (p.length === 0) return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0], center: [0, 0, 0] };
  return {
    min, max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
  };
}

export function boundsOfMany(meshes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const b = computeBounds(m);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  }
  if (!isFinite(min[0])) return null;
  return {
    min, max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
  };
}

/** Volume signé (positif si les normales pointent vers l'extérieur). En mm³. */
export function signedVolume(mesh) {
  const p = mesh.positions, idx = mesh.indices;
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

export function flipWinding(mesh) {
  const idx = Uint32Array.from(mesh.indices);
  for (let t = 0; t < idx.length; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  return { positions: mesh.positions, indices: idx };
}

/** Nombre d'arêtes de bord (0 = maillage fermé / étanche). */
export function countOpenEdges(mesh) {
  const idx = mesh.indices;
  const edges = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = idx[t + e], b = idx[t + (e + 1) % 3];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  let open = 0;
  for (const n of edges.values()) if (n === 1) open++;
  return open;
}

/** Applique une matrice 4x4 (tableau column-major de 16 nombres, comme THREE.Matrix4.elements). */
export function transformMesh(mesh, m) {
  const p = mesh.positions;
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
    out[i] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    out[i + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    out[i + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
  }
  let indices = mesh.indices;
  // Une matrice à déterminant négatif (miroir) inverse l'orientation des faces.
  const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  if (det < 0) indices = flipWinding(mesh).indices;
  return { positions: out, indices };
}

/** Sépare un maillage en composantes connexes (morceaux qui ne se touchent pas). */
export function splitConnected(mesh) {
  const idx = mesh.indices;
  const nv = mesh.positions.length / 3;
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < idx.length; t += 3) { unite(idx[t], idx[t + 1]); unite(idx[t], idx[t + 2]); }

  const groups = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(idx[t]);
    let g = groups.get(r);
    if (!g) { g = []; groups.set(r, g); }
    g.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const result = [];
  for (const tris of groups.values()) result.push(compactMesh(mesh.positions, tris));
  // Du plus gros au plus petit
  result.sort((a, b) => b.indices.length - a.indices.length);
  return result;
}

/** Construit un maillage ne contenant que les sommets utilisés par la liste de triangles. */
export function compactMesh(positions, triIndices) {
  const remap = new Map();
  const out = [];
  const idx = new Uint32Array(triIndices.length);
  for (let i = 0; i < triIndices.length; i++) {
    const old = triIndices[i];
    let n = remap.get(old);
    if (n === undefined) {
      n = out.length / 3;
      remap.set(old, n);
      out.push(positions[old * 3], positions[old * 3 + 1], positions[old * 3 + 2]);
    }
    idx[i] = n;
  }
  return { positions: Float64Array.from(out), indices: idx };
}

export function cloneMesh(mesh) {
  return { positions: Float64Array.from(mesh.positions), indices: Uint32Array.from(mesh.indices) };
}
