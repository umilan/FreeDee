// Reduce (Actions → Reduce): fewer triangles for the selected meshes — keep a share you set (50 %, 20 % …), for
// low-poly copies of heavy models. Edge collapses in order of least change to the shape (quadric error): a point
// merges into a neighbour, so no point moves and texture coordinates stay valid. Points on open edges and on
// texture seams stay (the outline and the texture layout keep), a collapse that would flip a face or tear the
// surface is skipped — so a mesh full of seams may not get all the way down to the share. Runs with the progress
// card (Cancel puts the meshes back); one ⌘Z for all of them.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/** The triangles of a geometry. */
export function trisOf(g) { return (g.index ? g.index.count : g.attributes.position.count) / 3; }

/**
 * A reduced copy of geom with about keep × its triangles (generator: yields [text, frac], returns the new
 * BufferGeometry, or null when nothing could go).
 */
export function* reduceSteps(geom, keep) {
  const faceGroup = groupsOfFaces(geom);
  const src = mergeVertices(geom); // (identical points joined: what is one point gets collapsed as one)
  const I = Uint32Array.from(src.index.array), P = src.attributes.position.array;
  const F = I.length / 3, n = src.attributes.position.count;
  const target = Math.max(4, Math.round(F * keep));
  if (target >= F) return null;
  yield ['Reading the mesh…', 0.02];
  // groups: the corners at one spot (a texture seam has several points there)
  const gid = new Int32Array(n), key = new Map(), gVerts = [];
  for (let v = 0; v < n; v++) {
    const k = `${P[3 * v]},${P[3 * v + 1]},${P[3 * v + 2]}`;
    let g = key.get(k);
    if (g === undefined) { g = gVerts.length; key.set(k, g); gVerts.push(v); } else gVerts[g] = -1; // -1: several points (a seam)
    gid[v] = g;
  }
  const G = gVerts.length;
  const pos = (g, out) => { const v = rep[g]; return out.set(P[3 * v], P[3 * v + 1], P[3 * v + 2]); };
  const rep = new Int32Array(G); for (let v = n - 1; v >= 0; v--) rep[gid[v]] = v;
  const alive = new Uint8Array(F).fill(1);
  const faces = Array.from({ length: G }, () => []);
  let live = F;
  for (let f = 0; f < F; f++) {
    const a = gid[I[3 * f]], b = gid[I[3 * f + 1]], c = gid[I[3 * f + 2]];
    if (a === b || b === c || a === c) { alive[f] = 0; live--; continue; }
    faces[a].push(f); faces[b].push(f); faces[c].push(f);
  }
  yield ['Finding edges…', 0.06];
  // locked: open edges (one face) and seams
  const locked = new Uint8Array(G), edgeCount = new Map();
  for (let f = 0; f < F; f++) {
    if (!alive[f]) continue;
    for (let k = 0; k < 3; k++) {
      const a = gid[I[3 * f + k]], b = gid[I[3 * f + (k + 1) % 3]], e = a < b ? a * G + b : b * G + a;
      edgeCount.set(e, (edgeCount.get(e) || 0) + 1);
    }
  }
  for (const [e, c] of edgeCount) if (c !== 2) { locked[Math.floor(e / G)] = 1; locked[e % G] = 1; }
  for (let g = 0; g < G; g++) if (gVerts[g] < 0) locked[g] = 1;
  // quadrics (area-weighted planes of the faces around each point)
  const Q = new Float64Array(G * 10), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
  for (let f = 0; f < F; f++) {
    if (!alive[f]) continue;
    const a = gid[I[3 * f]], b = gid[I[3 * f + 1]], c = gid[I[3 * f + 2]];
    pos(a, A); pos(b, B); pos(c, C);
    N.subVectors(B, A).cross(C.sub(A));
    const len = N.length();
    if (len < 1e-20) continue;
    N.divideScalar(len);
    const w = len / 2, d = -N.dot(A), q = [N.x * N.x, N.x * N.y, N.x * N.z, N.x * d, N.y * N.y, N.y * N.z, N.y * d, N.z * N.z, N.z * d, d * d];
    for (const g of [a, b, c]) for (let i = 0; i < 10; i++) Q[g * 10 + i] += w * q[i];
  }
  const cost = (u, v) => { // (Q_u + Q_v) at v's spot
    const v3 = rep[v], x = P[3 * v3], y = P[3 * v3 + 1], z = P[3 * v3 + 2];
    let s = 0;
    for (const g of [u, v]) {
      const q = Q.subarray(g * 10, g * 10 + 10);
      s += q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
    }
    return Math.max(0, s);
  };
  // the heap of collapses u → v (lazy: an entry counts while both ends' versions are as stamped)
  const ver = new Uint32Array(G), heap = new Heap();
  const mark = new Uint32Array(G); let stamp = 0;
  const neighbours = (g) => { // (a list, each point once)
    const out = []; stamp++;
    for (const f of faces[g]) if (alive[f]) for (let k = 0; k < 3; k++) { const x = gid[I[3 * f + k]]; if (x !== g && mark[x] !== stamp) { mark[x] = stamp; out.push(x); } }
    return out;
  };
  const push = (u, v) => { if (!locked[u]) heap.push(cost(u, v), u, v, ver[u], ver[v]); };
  for (let g = 0; g < G; g++) for (const x of neighbours(g)) push(g, x);
  yield ['Reducing…', 0.12];
  const n0 = new THREE.Vector3(), n1 = new THREE.Vector3(), D1 = new THREE.Vector3();
  let done = 0;
  while (live > target && heap.size) {
    const [, u, v, vu, vv] = heap.pop();
    if (ver[u] !== vu || ver[v] !== vv || !faces[u].length) continue;
    // the faces on the edge, and the point of v they use (u's corners take it: same texture chart)
    const both = [], fu = faces[u].filter((f) => alive[f]);
    let vVert = -1;
    for (const f of fu) for (let k = 0; k < 3; k++) if (gid[I[3 * f + k]] === v) { both.push(f); vVert = I[3 * f + k]; }
    if (!both.length) continue;
    // keep it a surface: u and v may share only the points across the edge's faces
    const nu = neighbours(u), nv = new Set(neighbours(v)), across = [];
    for (const f of both) for (let k = 0; k < 3; k++) { const x = gid[I[3 * f + k]]; if (x !== u && x !== v) across.push(x); }
    let ok = true;
    for (const x of nu) if (x !== v && nv.has(x) && !across.includes(x)) { ok = false; break; }
    // no face may turn over or fold flat
    if (ok) {
      for (const f of fu) {
        if (both.includes(f)) continue;
        const g0 = gid[I[3 * f]], g1 = gid[I[3 * f + 1]], g2 = gid[I[3 * f + 2]];
        pos(g0, A); pos(g1, B); pos(g2, C);
        n0.subVectors(B, A).cross(D1.subVectors(C, A)); // before
        if (g0 === u) pos(v, A); else if (g1 === u) pos(v, B); else pos(v, C);
        n1.subVectors(B, A).cross(D1.subVectors(C, A)); // after (u at v's spot)
        const l0 = n0.lengthSq(), l1 = n1.lengthSq();
        if (l1 < l0 * 1e-4 || n0.dot(n1) <= 0.2 * Math.sqrt(l0 * l1)) { ok = false; break; }
      }
    }
    if (!ok) continue;
    // collapse
    for (const f of both) { alive[f] = 0; live--; }
    for (const f of fu) {
      if (!alive[f]) continue;
      for (let k = 0; k < 3; k++) if (gid[I[3 * f + k]] === u) I[3 * f + k] = vVert;
      faces[v].push(f);
    }
    faces[u] = [];
    for (let i = 0; i < 10; i++) Q[v * 10 + i] += Q[u * 10 + i];
    ver[u]++; ver[v]++;
    faces[v] = faces[v].filter((f) => alive[f]);
    for (const x of neighbours(v)) { push(x, v); push(v, x); }
    if (++done % 10000 === 0) yield ['Reducing…', 0.12 + 0.83 * (1 - (live - target) / Math.max(1, F - target))];
  }
  yield ['Building the mesh…', 0.96];
  return build(src, I, alive, faceGroup);
}

/** Each face's material group (from the geometry's groups; -1: none). */
function groupsOfFaces(g) {
  const F = trisOf(g), out = new Int32Array(F).fill(-1);
  for (const gr of g.groups || []) for (let f = gr.start / 3, e = Math.min(F, (gr.start + gr.count) / 3); f < e; f++) out[f] = gr.materialIndex ?? 0;
  return out;
}

/** The new geometry: the faces left (in their material groups), with only the points they use. */
function build(src, I, alive, faceGroup) {
  const F = alive.length, order = [];
  for (let f = 0; f < F; f++) if (alive[f]) order.push(f);
  const hasGroups = faceGroup.some((x) => x >= 0);
  if (hasGroups) order.sort((a, b) => faceGroup[a] - faceGroup[b] || a - b);
  const map = new Int32Array(src.attributes.position.count).fill(-1), idx = new Uint32Array(order.length * 3);
  let m = 0;
  order.forEach((f, i) => { for (let k = 0; k < 3; k++) { const v = I[3 * f + k]; if (map[v] < 0) map[v] = m++; idx[3 * i + k] = map[v]; } });
  const out = new THREE.BufferGeometry();
  const copy = (at) => {
    const s = at.itemSize, arr = new at.array.constructor(m * s);
    for (let v = 0; v < map.length; v++) if (map[v] >= 0) for (let j = 0; j < s; j++) arr[map[v] * s + j] = at.array[v * s + j];
    return new THREE.BufferAttribute(arr, s, at.normalized);
  };
  for (const [name, at] of Object.entries(src.attributes)) out.setAttribute(name, copy(at));
  for (const [name, list] of Object.entries(src.morphAttributes || {})) out.morphAttributes[name] = list.map(copy);
  out.setIndex(new THREE.BufferAttribute(m > 65535 ? idx : Uint16Array.from(idx), 1));
  if (hasGroups) {
    let start = 0;
    while (start < order.length) {
      const g = faceGroup[order[start]];
      let end = start;
      while (end < order.length && faceGroup[order[end]] === g) end++;
      out.addGroup(start * 3, (end - start) * 3, Math.max(0, g));
      start = end;
    }
  }
  return out;
}

/** A binary min-heap of collapses: cost, u, v and the two versions they were stamped with. */
class Heap {
  constructor() { this.c = []; this.d = []; }
  get size() { return this.c.length; }
  push(cost, u, v, vu, vv) {
    const c = this.c, d = this.d;
    let i = c.length;
    c.push(cost); d.push([u, v, vu, vv]);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p] <= c[i]) break;
      [c[p], c[i]] = [c[i], c[p]]; [d[p], d[i]] = [d[i], d[p]];
      i = p;
    }
  }
  pop() {
    const c = this.c, d = this.d, top = [c[0], ...d[0]];
    const lc = c.pop(), ld = d.pop();
    if (c.length) {
      c[0] = lc; d[0] = ld;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let s = i;
        if (l < c.length && c[l] < c[s]) s = l;
        if (r < c.length && c[r] < c[s]) s = r;
        if (s === i) break;
        [c[s], c[i]] = [c[i], c[s]]; [d[s], d[i]] = [d[i], d[s]];
        i = s;
      }
    }
    return top;
  }
}
