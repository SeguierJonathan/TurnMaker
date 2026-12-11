// Lecture de maillages simples (STL binaire/ASCII, OBJ) pour les modèles 3D de machine.
// Retourne { positions: Float32Array, indices: Uint32Array }.

export function readMeshFile(buffer, fileName) {
  const ext = fileName.toLowerCase().split('.').pop();
  if (ext === 'stl') return readStl(buffer);
  if (ext === 'obj') return readObj(new TextDecoder().decode(buffer));
  throw new Error('Format non pris en charge (STL ou OBJ attendu).');
}

function readStl(buffer) {
  const dv = new DataView(buffer);
  if (buffer.byteLength >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === buffer.byteLength) return readStlBinary(dv, n);
  }
  return readStlAscii(new TextDecoder().decode(buffer));
}

function readStlBinary(dv, n) {
  const positions = new Float32Array(n * 9);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // normale ignorée
    for (let k = 0; k < 9; k++) { positions[t * 9 + k] = dv.getFloat32(o, true); o += 4; }
    o += 2;
  }
  return sequential(positions);
}

function readStlAscii(text) {
  const out = [];
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  let m;
  while ((m = re.exec(text))) out.push(+m[1], +m[2], +m[3]);
  if (!out.length) throw new Error('STL vide ou illisible.');
  return sequential(Float32Array.from(out));
}

function readObj(text) {
  const verts = [];
  const idx = [];
  for (const line of text.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') verts.push(+p[1], +p[2], +p[3]);
    else if (p[0] === 'f') {
      const f = p.slice(1).map((s) => {
        const i = parseInt(s.split('/')[0], 10);
        return i < 0 ? verts.length / 3 + i : i - 1;
      });
      for (let k = 1; k < f.length - 1; k++) idx.push(f[0], f[k], f[k + 1]);
    }
  }
  if (!idx.length) throw new Error('OBJ sans faces.');
  return { positions: Float32Array.from(verts), indices: Uint32Array.from(idx) };
}

function sequential(positions) {
  const n = positions.length / 3;
  const indices = new Uint32Array(n);
  for (let i = 0; i < n; i++) indices[i] = i;
  return { positions, indices };
}
