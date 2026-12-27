// Selection → Separate parts: a layer whose mesh is made of pieces that share no point (a car's windows in one
// mesh, a scan's loose bits) becomes a group of the same name, one mesh per piece ("Name 1", "Name 2" …), each with
// its own centre point, in the layer's place. Materials stay shared. One ⌘Z; kept with the session as the operation
// { sep: path, n, c: [centres] } (replayed on reload) plus the pieces' shapes, saved as edited meshes.
import * as THREE from 'three';
import { islandsOf } from './islands.js';
import { markEdited } from './meshsave.js';

/** Whether layer o can be separated: one plain mesh (no app parts inside) of more than one piece. */
export function separable(o) {
  if (!o?.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.userData.entry || o.userData.measure || o.userData.lookPart) return false;
  if (o.children.some((c) => !c.userData.lookPart && !c.userData.primWire && !c.userData.measurePart)) return false; // (layers inside it: left alone)
  return true;
}

const r6 = (v) => +v.toFixed(6);

/**
 * Split mesh o (not yet in the scene's history): returns { g, op-parts } — the group in its place is built, not
 * inserted. centres: given (replay) or worked out; null when it is one piece.
 */
export function separateBuild(o, given = null) {
  let parts = islandsOf(o.geometry);
  if (!parts && !given) return null;
  parts ||= [];
  const g = new THREE.Group();
  g.name = o.name || 'Mesh';
  o.updateMatrix();
  g.matrix.copy(o.matrix); g.matrix.decompose(g.position, g.quaternion, g.scale);
  g.visible = o.visible;
  if (o.userData.locked) g.userData.locked = true;
  const n = given ? given.length : parts.length, ms = [];
  for (let i = 0; i < n; i++) {
    const p = parts[i];
    // (replaying: the saved centres place them; a missing piece gets an empty shape — its saved one comes next)
    const geo = p ? p.geometry : new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    const c = given ? new THREE.Vector3().fromArray(given[i]) : p.centre;
    if (p && given) geo.translate(p.centre.x - c.x, p.centre.y - c.y, p.centre.z - c.z); // (its own centre: as saved)
    const m = new THREE.Mesh(geo, o.material);
    m.name = `${g.name} ${i + 1}`;
    m.position.copy(c);
    m.castShadow = o.castShadow; m.receiveShadow = o.receiveShadow;
    for (const k of ['behave', 'origMaterial', 'look', 'matAdj']) if (o.userData[k] !== undefined) m.userData[k] = k === 'look' || k === 'matAdj' ? { ...o.userData[k] } : o.userData[k];
    markEdited(geo); // (kept with the session as it is: a later edit of the layer before it doesn't matter)
    g.add(m); ms.push(m);
  }
  return { g, ms, centres: ms.map((m) => m.position.toArray().map(r6)) };
}

/** Put group g where o is (same parent, same place in the list) and take o out. */
export function swapIn(o, g) {
  const par = o.parent, i = par.children.indexOf(o);
  par.remove(o);
  par.add(g);
  par.children.splice(par.children.indexOf(g), 1);
  par.children.splice(i, 0, g);
  g.parent = par;
  return i;
}

/** Session replay of { sep, n, c }: at(path) separated again. */
export function replaySeparate(p, at) {
  const o = at(p.sep);
  if (!o?.parent || !separable(o)) return false;
  const r = separateBuild(o, p.c);
  if (!r) return false;
  swapIn(o, r.g);
  return true;
}
