// Walk mode: a Detachable mesh made of separate pieces (islands: parts that share no point, like a car's windows
// in one mesh) comes apart into one mesh per piece while walking, each with its own centre — so Grab, the Gun and
// hits take one window, not all of them. The original mesh keeps its place in the layers and the session: its
// geometry is set aside (empty) and the pieces are its children (userData.island: not saved, not in the layers).
// Leaving walk mode puts the original geometry back and removes the pieces.
import * as THREE from 'three';
import { isDetachable } from './behave.js';

const MAX_ISLANDS = 200;   // more pieces than this: left whole (a mesh of crumbs)
const MAX_TRIS = 500000;   // a bigger mesh: left whole (too slow to sort)

/** Split mesh geometry g into its islands (by shared points, welded by position): [{ geometry, centre }] or null (one island). */
export function islandsOf(g) {
  const P = g.attributes.position;
  if (!P) return null;
  const idx = g.index ? g.index.array : null, nTri = (idx ? idx.length : P.count) / 3;
  if (nTri < 2 || nTri > MAX_TRIS) return null;
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  // weld: one id per position (UV seams split points that are the same place)
  const key = new Map(), weld = new Int32Array(P.count);
  const bb = (g.boundingBox || (g.computeBoundingBox(), g.boundingBox)), q = Math.max(1e-9, bb.getSize(new THREE.Vector3()).length() * 1e-6);
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) / q)},${Math.round(P.getY(i) / q)},${Math.round(P.getZ(i) / q)}`;
    let w = key.get(k); if (w === undefined) { w = key.size; key.set(k, w); }
    weld[i] = w;
  }
  const parent = new Int32Array(key.size); for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let t = 0; t < nTri; t++) {
    const a = find(weld[vi(t, 0)]), b = find(weld[vi(t, 1)]), c = find(weld[vi(t, 2)]);
    if (a !== b) parent[b] = a;
    const a2 = find(a); if (a2 !== find(c)) parent[find(c)] = a2;
  }
  const comp = new Map(); // root → [triangles]
  for (let t = 0; t < nTri; t++) { const r = find(weld[vi(t, 0)]); let l = comp.get(r); if (!l) comp.set(r, (l = [])); l.push(t); }
  if (comp.size < 2 || comp.size > MAX_ISLANDS) return null;
  // the material group of each triangle (multi-material meshes)
  const groupOf = (t) => { for (const gr of g.groups) if (t * 3 >= gr.start && t * 3 < gr.start + gr.count) return gr.materialIndex ?? 0; return 0; };
  const out = [];
  for (const tris of comp.values()) {
    if (g.groups.length) tris.sort((a, b) => groupOf(a) - groupOf(b));
    const map = new Map(), order = [];
    const index = new Uint32Array(tris.length * 3);
    tris.forEach((t, j) => { for (let k = 0; k < 3; k++) { const v = vi(t, k); let n = map.get(v); if (n === undefined) { n = order.length; map.set(v, n); order.push(v); } index[j * 3 + k] = n; } });
    const ng = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(g.attributes)) {
      const s = attr.itemSize, src = attr, arr = new attr.array.constructor(order.length * s);
      for (let i = 0; i < order.length; i++) for (let c = 0; c < s; c++) arr[i * s + c] = src.getComponent ? src.getComponent(order[i], c) : src.array[order[i] * s + c];
      ng.setAttribute(name, new THREE.BufferAttribute(arr, s, attr.normalized));
    }
    ng.setIndex(new THREE.BufferAttribute(index, 1));
    if (g.groups.length) { let start = 0, cur = groupOf(tris[0]); tris.forEach((t, j) => { const m = groupOf(t); if (m !== cur) { ng.addGroup(start, j * 3 - start, cur); start = j * 3; cur = m; } }); ng.addGroup(start, tris.length * 3 - start, cur); }
    ng.computeBoundingBox();
    const centre = ng.boundingBox.getCenter(new THREE.Vector3());
    ng.translate(-centre.x, -centre.y, -centre.z); // its own centre
    ng.computeBoundingSphere();
    out.push({ geometry: ng, centre });
  }
  return out;
}

export class Islands {
  constructor(app) { this.app = app; this.split = []; } // [{ mesh, geometry (its own), pieces }]

  /** Walk starts: split every Detachable mesh that has separate pieces. Returns how many meshes came apart. */
  splitAll() {
    this.restore();
    let n = 0;
    for (const e of this.app.models.entries) {
      const list = [];
      e.inner?.traverse((m) => { if (m.isMesh && !m.isSkinnedMesh && !m.isInstancedMesh && !m.userData.lookPart && !m.userData.island && m.visible !== false && isDetachable(m)) list.push(m); });
      for (const m of list) if (this.splitMesh(m)) n++;
    }
    return n;
  }

  /** One mesh into its pieces (children with their own centres); the mesh keeps no faces meanwhile. */
  splitMesh(m) {
    const parts = islandsOf(m.geometry);
    if (!parts) return false;
    const pieces = parts.map((p, i) => {
      const c = new THREE.Mesh(p.geometry, m.material);
      c.name = `${m.name || 'Mesh'} · ${i + 1}`;
      c.position.copy(p.centre); // (in the mesh's space: where that piece was)
      c.castShadow = m.castShadow; c.receiveShadow = m.receiveShadow;
      Object.assign(c.userData, { island: true, behave: m.userData.behave });
      if (m.userData.origMaterial) c.userData.origMaterial = m.userData.origMaterial;
      m.add(c);
      return c;
    });
    const own = m.geometry, empty = own.clone();
    empty.setIndex(new THREE.BufferAttribute(new Uint32Array(0), 1)); empty.groups = [];
    m.geometry = empty;
    m.userData.splitIslands = true; // (walk mode: its pieces are the things, not it)
    this.split.push({ mesh: m, geometry: own, empty, pieces });
    return true;
  }

  /** Leaving walk mode: the meshes whole again, the pieces gone (wherever they went). */
  restore() {
    for (const s of this.split) {
      for (const c of s.pieces) { c.removeFromParent(); c.geometry.dispose(); }
      s.mesh.geometry = s.geometry; s.empty.dispose();
      delete s.mesh.userData.splitIslands;
    }
    const had = this.split.length > 0;
    this.split = [];
    return had;
  }
}
