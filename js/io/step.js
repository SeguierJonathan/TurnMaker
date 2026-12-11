// Lecture STEP / IGES via OpenCascade (occt-import-js), dans un Web Worker pour ne pas bloquer l'interface.
import { createMesh, weldMesh } from '../geometry/mesh.js';

const WORKER_URL = new URL('../../vendor/occt/occt-import-js-worker.js', import.meta.url);

const QUALITY = {
  rapide: { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.003, angularDeflection: 0.8 },
  normal: { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 },
  fin: { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0003, angularDeflection: 0.2 },
};

/**
 * Lit un fichier STEP/IGES et renvoie une liste d'éléments :
 * [{ name, group, mesh, color }]
 */
export async function readStep(buffer, fileName, quality = 'normal') {
  const ext = fileName.toLowerCase().split('.').pop();
  const format = ext === 'igs' || ext === 'iges' ? 'iges' : 'step';
  const params = { linearUnit: 'millimeter', ...(QUALITY[quality] || QUALITY.normal) };

  const result = await new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL);
    worker.onmessage = (ev) => { worker.terminate(); resolve(ev.data); };
    worker.onerror = (ev) => { worker.terminate(); reject(new Error(ev.message || 'Erreur du lecteur STEP')); };
    worker.postMessage({ format, buffer: new Uint8Array(buffer), params });
  });

  if (!result || !result.success) throw new Error('Le fichier n\'a pas pu être lu (STEP invalide ou non supporté).');

  const items = [];
  const nameCount = new Map();
  const visit = (node, path) => {
    const label = (node.name || '').trim();
    const here = label ? [...path, label] : path;
    for (const mi of node.meshes) {
      const m = result.meshes[mi];
      const pos = m.attributes.position.array;
      const idx = m.index.array;
      if (!idx.length) continue;
      const mesh = weldMesh(createMesh(pos, idx), 1e-4);
      // Un nœud avec un seul corps porte le nom utile (ex. "AILE"), le corps s'appelle souvent "SOLID".
      const single = node.meshes.length === 1 && label;
      const meshName = (m.name || '').trim();
      const generic = !meshName || /^(solid|body|part|corps|shape|solide)[\s_-]*\d*$/i.test(meshName);
      let name = single ? label : (generic ? (label || 'Corps') : meshName);
      const k = (nameCount.get(name) || 0) + 1;
      nameCount.set(name, k);
      if (k > 1) name = `${name} (${k})`;
      items.push({
        name,
        group: (single ? path : here).join(' / '),
        mesh,
        color: m.color ? rgbToHex(m.color) : null,
      });
    }
    for (const c of node.children) visit(c, here);
  };
  visit(result.root, []);
  return items;
}

function rgbToHex(c) {
  const h = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return '#' + h(c[0]) + h(c[1]) + h(c[2]);
}
