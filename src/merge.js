// Selection → Merge: the selected layers' meshes become one mesh that looks exactly the same — every part keeps its
// materials (one material slot each, shared materials once) with its UVs, vertex colours, normals and tangents, so
// textures sit where they did; mirrored parts keep their faces' facing. Faces are ordered by material, so the
// merged mesh draws in one call per material. Its centre point is the middle of what it holds; it takes the first
// layer's place and name. Looks and adjustments are kept when the parts share them (a look is one per mesh: parts
// with different looks are refused rather than changed). One ⌘Z; kept with the session as { mrg: [paths] } (replayed
// on reload) plus the merged shape, saved as an edited mesh.
import * as THREE from 'three';
import { markEdited } from './meshsave.js';
import { effectiveLook, effectiveAdj } from './looks.js';

const ATTRS = ['position', 'normal', 'uv', 'uv1', 'uv2', 'uv3', 'color', 'tangent']; // (others — skinning, morphs — are not merged)
const skip = (o) => o.userData.lookPart || o.userData.measure || o.userData.measurePart || o.userData.primWire || o.userData.island || o.userData.symGhost;

/** The meshes layers hold (themselves or inside), visible ones only: { meshes, hidden } (hidden: some are not shown). */
export function meshesIn(layers) {
  const meshes = [], seen = new Set();
  let hidden = false;
  for (const l of layers) l.traverse((o) => {
    if (skip(o) || seen.has(o)) return;
    seen.add(o);
    if (!o.isMesh) return;
    let vis = true; for (let x = o; x && x !== l.parent; x = x.parent) if (!x.visible) vis = false;
    if (!vis) { hidden = true; return; }
    if (!o.isSkinnedMesh && !o.isInstancedMesh && o.geometry?.attributes?.position) meshes.push(o);
  });
  return { meshes, hidden };
}

/** Why layers can't be merged (a message), or '' when they can. */
export function mergeProblem(layers) {
  if (layers.some((l) => l.userData.entry || l.userData.measure)) return 'Whole models and dimension lines can\'t be merged — select layers inside them';
  const { meshes, hidden } = meshesIn(layers);
  if (hidden) return 'Some of them are hidden — show or delete those first';
  if (meshes.length < 2) return 'Select two or more meshes (⇧-click) to merge';
  const key = (m) => JSON.stringify([effectiveLook(m) || null, effectiveAdj(m) || null]);
  const k0 = key(meshes[0]);
  if (meshes.some((m) => key(m) !== k0)) return 'They have different looks or adjustments (Material) — a mesh has one, so merging would change how they look: give them the same first';
  return '';
}

/**
 * Merge the meshes of layers into one new mesh for parent `par` (not inserted): returns it, or null. Materials: each
 * part's own (its file material, origMaterial, as the look comes from the layer).
 */
export function mergeBuild(layers, par, name) {
  const { meshes } = meshesIn(layers);
  if (meshes.length < 2) return null;
  par.updateWorldMatrix(true, false);
  const toPar = par.matrixWorld.clone().invert();
  const mats = [], matIdx = new Map(), names = new Set();
  const look = effectiveLook(meshes[0]);
  for (const m of meshes) for (const a of ATTRS) if (m.geometry.attributes[a]) names.add(a);
  if (!meshes.every((m) => m.geometry.attributes.tangent)) names.delete('tangent'); // (only when all have them)
  const size = {}; for (const a of names) size[a] = Math.max(...meshes.map((m) => m.geometry.attributes[a]?.itemSize || 0));
  let nv = 0; for (const m of meshes) nv += m.geometry.attributes.position.count;
  const out = {}; for (const a of names) out[a] = new Float32Array(nv * size[a]);
  const buckets = []; // per material: [vertex index triples]
  const box = new THREE.Box3(), v = new THREE.Vector3(), nm = new THREE.Matrix3(), M = new THREE.Matrix4();
  let base = 0;
  for (const m of meshes) {
    m.updateWorldMatrix(true, false);
    M.multiplyMatrices(toPar, m.matrixWorld); nm.getNormalMatrix(M);
    const flip = M.determinant() < 0, g = m.geometry, P = g.attributes.position, n = P.count;
    for (const a of names) {
      const src = g.attributes[a], s = size[a], dst = out[a];
      for (let i = 0; i < n; i++) {
        const o = (base + i) * s;
        if (!src) { if (a === 'color') for (let c = 0; c < s; c++) dst[o + c] = 1; continue; } // (white: a material without vertex colours ignores them)
        if (a === 'position') { v.fromBufferAttribute(src, i).applyMatrix4(M); dst[o] = v.x; dst[o + 1] = v.y; dst[o + 2] = v.z; box.expandByPoint(v); }
        else if (a === 'normal') { v.fromBufferAttribute(src, i).applyMatrix3(nm).normalize(); dst[o] = v.x; dst[o + 1] = v.y; dst[o + 2] = v.z; }
        else if (a === 'tangent') { v.set(src.getX(i), src.getY(i), src.getZ(i)).transformDirection(M); dst[o] = v.x; dst[o + 1] = v.y; dst[o + 2] = v.z; dst[o + 3] = (src.getW(i) || 1) * (flip ? -1 : 1); }
        else for (let c = 0; c < s; c++) dst[o + c] = c < src.itemSize ? src.getComponent(i, c) : 1;
      }
    }
    // faces, by material (its file material: the look, if any, is the layer's — carried over below)
    const own = m.userData.origMaterial ?? m.material, list = Array.isArray(own) ? own : [own];
    const slot = (mi) => { const mat = list[mi] ?? list[0]; if (!matIdx.has(mat)) { matIdx.set(mat, mats.length); mats.push(mat); buckets.push([]); } return matIdx.get(mat); };
    const I = g.index, F = (I ? I.count : n - (n % 3)) / 3, vi = (k) => base + (I ? I.getX(k) : k);
    const groupAt = (f) => { if (!Array.isArray(own) || !g.groups.length) return 0; for (const gr of g.groups) if (f * 3 >= gr.start && f * 3 < gr.start + gr.count) return gr.materialIndex ?? 0; return -1; };
    for (let f = 0; f < F; f++) {
      const mi = groupAt(f);
      if (mi < 0) continue; // (in no group: not drawn — so not merged either)
      const b = buckets[slot(mi)];
      if (flip) b.push(vi(3 * f), vi(3 * f + 2), vi(3 * f + 1)); else b.push(vi(3 * f), vi(3 * f + 1), vi(3 * f + 2));
    }
    base += n;
  }
  const centre = box.getCenter(new THREE.Vector3());
  const geo = new THREE.BufferGeometry();
  for (const a of names) geo.setAttribute(a, new THREE.BufferAttribute(out[a], size[a]));
  const total = buckets.reduce((s, b) => s + b.length, 0), index = new (nv > 65535 ? Uint32Array : Uint16Array)(total);
  let w = 0;
  buckets.forEach((b, k) => { index.set(b, w); geo.addGroup(w, b.length, k); w += b.length; });
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.translate(-centre.x, -centre.y, -centre.z);
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  markEdited(geo); // (kept with the session as it is)
  const mesh = new THREE.Mesh(geo, mats.length === 1 ? mats[0] : mats);
  mesh.name = name || meshes[0].name || 'Merged';
  mesh.position.copy(centre);
  mesh.castShadow = meshes.some((m) => m.castShadow); mesh.receiveShadow = meshes.some((m) => m.receiveShadow);
  const behave = meshes[0].userData.behave;
  if (behave && meshes.every((m) => m.userData.behave === behave)) mesh.userData.behave = behave;
  mesh.userData.mergedLook = look ? JSON.parse(JSON.stringify(look)) : null; // (main.js sets it when its new place doesn't give it already)
  return mesh;
}

/** Session replay of { mrg: [paths], at, i, name }: the same layers merged again (their shape comes from the save). */
export function replayMerge(p, at) {
  const layers = p.mrg.map(at);
  const par = at(p.at);
  if (layers.some((l) => !l?.parent) || !par) return false;
  const m = mergeBuild(layers, par, p.name);
  if (!m) return false;
  for (const l of layers) l.parent?.remove(l);
  par.add(m); par.children.splice(par.children.indexOf(m), 1); par.children.splice(Math.min(p.i, par.children.length), 0, m);
  delete m.userData.mergedLook;
  return true;
}
