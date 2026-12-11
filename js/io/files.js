// Fichiers : téléchargement, noms sûrs, projet TurnMaker (.turn = JSON compressé, maillages en base 64).

export const PROJECT_EXT = '.turn';

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const safeFileName = (s) => (String(s || 'projet').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\-. ]+/g, '_').trim() || 'projet');

function toB64(arr) {
  const b = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function gzip(text) {
  if (typeof CompressionStream !== 'function') return new Blob([text], { type: 'application/json' });
  const cs = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Blob([await new Response(cs).arrayBuffer()], { type: 'application/x-turnmaker' });
}
async function gunzip(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b) {
    const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(ds).text();
  }
  return new TextDecoder().decode(buf);
}

/** Projet → Blob. data : { name, bodies, setup, ops, tools, view } */
export async function encodeProject({ name, bodies, setup, ops, tools, view }) {
  const json = JSON.stringify({
    format: 'turnmaker-project', version: 1, name, setup, ops, tools, view,
    bodies: bodies.map((b) => ({
      id: b.id, name: b.name, color: b.color, visible: b.visible, role: b.role || 'part',
      positions: toB64(Float32Array.from(b.mesh.positions)), indices: toB64(Uint32Array.from(b.mesh.indices)),
    })),
  });
  return gzip(json);
}

export async function decodeProject(buf) {
  const data = JSON.parse(await gunzip(buf));
  if (data.format !== 'turnmaker-project') throw new Error('Ce fichier n’est pas un projet TurnMaker.');
  data.bodies = (data.bodies || []).map((b) => ({
    ...b,
    mesh: { positions: Float64Array.from(new Float32Array(fromB64(b.positions))), indices: new Uint32Array(fromB64(b.indices)) },
    positions: undefined, indices: undefined,
  }));
  return data;
}
