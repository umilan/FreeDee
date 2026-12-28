// Even faces: rebuilds a mesh's triangles at one size — long edges split, very short ones merged, diagonals
// turned where a triangle is a long thin sliver (isotropic remeshing, without moving points sideways). The texture
// stays: a new point takes its texture coordinates (and normal, colour…) from inside its own triangle, so seams stay
// where they are; merging and turning happen only where the surface is about flat and there is no seam or edge of
// the mesh. Used by Actions → Even faces (main.js evenFaces) and mesh edit's Select menu (vertsel.js).
import * as THREE from 'three';

const HI = 4 / 3, LO = 4 / 5;          // edges longer than HI × size split, shorter than LO × size merge

/** The edge length a mesh's triangles have on average (as equal-sided triangles of its area); only: triangles to count. */
export function meanEdge(geom, only = null) {
  const P = geom.attributes.position, I = geom.index ? geom.index.array : null, F = (I ? I.length : P.count) / 3;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let area = 0, n = 0;
  for (let t = 0; t < F; t++) {
    if (only && !only[t]) continue;
    a.fromBufferAttribute(P, I ? I[3 * t] : 3 * t); b.fromBufferAttribute(P, I ? I[3 * t + 1] : 3 * t + 1); c.fromBufferAttribute(P, I ? I[3 * t + 2] : 3 * t + 2);
    area += b.sub(a).cross(c.sub(a)).length() / 2; n++;
  }
  return n ? Math.sqrt((4 * area) / (Math.sqrt(3) * n)) : 0;
}

/** Why geom can't be evened (a skinned or morphing mesh), or null. */
export function evenRefusal(geom) {
  if (geom.attributes.skinIndex) return 'a skinned (animated) mesh';
  if (Object.values(geom.morphAttributes || {}).some((l) => l?.length)) return 'a mesh with shape keys';
  return null;
}

/**
 * Even faces of geom (a generator for busy.js drive): size × its mean edge length (meanEdge) is the new edge length;
 * only: per triangle, 1 where it may change (mesh edit's selected faces), or null for all; opts.flat: how bent (°) the
 * surface may be where faces merge (diagonals turn within 40 % of it), opts.rounds: passes. Returns
 * { attributes, index, groups, before, after } — or null (nothing changed).
 */
export function* evenSteps(geom, size = 1, only = null, opts = {}) {
  const flat = Math.min(45, Math.max(1, opts.flat ?? 10)), ROUNDS = Math.round(Math.min(10, Math.max(1, opts.rounds ?? 5)));
  const FLAT_MERGE = Math.cos(flat * Math.PI / 180), FLAT_FLIP = Math.cos(Math.max(1, flat * 0.4) * Math.PI / 180); // (how flat around)
  const PA = geom.attributes.position, I0 = geom.index ? geom.index.array : null, F0 = (I0 ? I0.length : PA.count) / 3;
  const L = meanEdge(geom, only) * size;
  if (!(L > 0)) return null;
  yield ['Reading the mesh…', 0.02];
  // the other attributes: one store, grown by new corners (texture coordinates, normals, colours…)
  const names = Object.keys(geom.attributes).filter((k) => k !== 'position');
  const store = names.map((k) => { const at = geom.attributes[k], s = at.itemSize, arr = new Array(at.count * s); for (let i = 0; i < at.count; i++) for (let c = 0; c < s; c++) arr[i * s + c] = at.getComponent(i, c); return { k, s, arr, normal: k === 'normal' }; }); // (normalized ones read as 0…1)
  let nAttr = PA.count;
  const mix = (x, y) => { for (const st of store) { const s = st.s; for (let c = 0; c < s; c++) st.arr.push((st.arr[x * s + c] + st.arr[y * s + c]) / 2); } return nAttr++; };
  const mixInto = (x, y) => { for (const st of store) { const s = st.s; for (let c = 0; c < s; c++) st.arr[x * s + c] = (st.arr[x * s + c] + st.arr[y * s + c]) / 2; } };
  // points: welded by place
  const P = [], weld = new Map(), vOf = new Int32Array(PA.count);
  for (let i = 0; i < PA.count; i++) {
    const x = PA.getX(i), y = PA.getY(i), z = PA.getZ(i), k = `${x},${y},${z}`;
    let v = weld.get(k);
    if (v === undefined) { v = P.length / 3; P.push(x, y, z); weld.set(k, v); }
    vOf[i] = v;
  }
  // triangles: points (tv), corners' attribute rows (tc), material (tm), may change (tok), alive
  const tv = [], tc = [], tm = [], tok = [], alive = [];
  const matOf = new Int32Array(F0);
  for (const g of geom.groups || []) for (let t = Math.floor(g.start / 3); t < Math.min(F0, Math.floor((g.start + g.count) / 3)); t++) matOf[t] = g.materialIndex || 0;
  for (let t = 0; t < F0; t++) {
    for (let k = 0; k < 3; k++) { const i = I0 ? I0[3 * t + k] : 3 * t + k; tv.push(vOf[i]); tc.push(i); }
    tm.push(matOf[t]); tok.push(!only || !!only[t]); alive.push(true);
  }
  if (P.length / 3 > 2e6) return null;
  const SH = 4294967296, key = (a, b) => (a < b ? a * SH + b : b * SH + a);
  const edges = new Map(), vt = []; // edge → its triangles · point → its triangles
  const vtOf = (v) => (vt[v] ||= []);
  const addTri = (t) => {
    for (let k = 0; k < 3; k++) {
      const a = tv[3 * t + k], b = tv[3 * t + (k + 1) % 3], e = key(a, b);
      let l = edges.get(e); if (!l) edges.set(e, (l = [])); l.push(t);
      vtOf(a).push(t);
    }
  };
  const remTri = (t) => {
    for (let k = 0; k < 3; k++) {
      const a = tv[3 * t + k], b = tv[3 * t + (k + 1) % 3], e = key(a, b), l = edges.get(e);
      if (l) { const j = l.indexOf(t); if (j >= 0) l.splice(j, 1); if (!l.length) edges.delete(e); }
      const r = vt[a]; if (r) { const j = r.indexOf(t); if (j >= 0) r.splice(j, 1); }
    }
  };
  for (let t = 0; t < F0; t++) if (tv[3 * t] !== tv[3 * t + 1] && tv[3 * t + 1] !== tv[3 * t + 2] && tv[3 * t] !== tv[3 * t + 2]) addTri(t); else alive[t] = false; // (degenerate: dropped)
  const len = (a, b) => Math.hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]);
  const nrm = (t, out, sub = -1, at = null) => { // a triangle's normal (point sub at place at, if given)
    const p = (k) => { const v = tv[3 * t + k]; return v === sub ? at : [P[3 * v], P[3 * v + 1], P[3 * v + 2]]; };
    const A = p(0), B = p(1), C = p(2);
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], wx = C[0] - A[0], wy = C[1] - A[1], wz = C[2] - A[2];
    let x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx; const l = Math.hypot(x, y, z);
    out[3] = l; if (l > 0) { x /= l; y /= l; z /= l; } out[0] = x; out[1] = y; out[2] = z; return out;
  };
  const okEdge = (l) => l && l.length === 2 && tok[l[0]] && tok[l[1]];
  const cornerOf = (t, v) => { for (let k = 0; k < 3; k++) if (tv[3 * t + k] === v) return 3 * t + k; return -1; };
  const hi = HI * L, lo = LO * L;
  const budget = Math.max(F0 * 4, 2e5);

  // split the edge a–b at its middle: each of its triangles becomes two (corners in the middle: from that triangle)
  const split = (a, b) => {
    const ts = edges.get(key(a, b));
    if (!ts || ts.length > 2 || ts.some((t) => !tok[t])) return false;
    const m = P.length / 3; P.push((P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2);
    const made = new Map();
    for (const t of [...ts]) {
      const ia = cornerOf(t, a), ib = cornerOf(t, b), ca = tc[ia], cb = tc[ib];
      const mk = ca < cb ? ca * SH + cb : cb * SH + ca;
      let cm = made.get(mk); if (cm === undefined) made.set(mk, (cm = mix(ca, cb)));
      remTri(t);
      const t2 = alive.length;
      for (let k = 0; k < 3; k++) { tv.push(tv[3 * t + k]); tc.push(tc[3 * t + k]); }
      tm.push(tm[t]); tok.push(true); alive.push(true);
      tv[ib] = m; tc[ib] = cm; // (this one: a … m)
      const ja = ia - 3 * t + 3 * t2; tv[ja] = m; tc[ja] = cm; // (the new one: m … b)
      addTri(t); addTri(t2);
    }
    return true;
  };

  // merge the edge a–b into its middle (only inside a flat, seamless, closed patch, and if no long edge or fold comes of it)
  const n1 = [0, 0, 0, 0], n2 = [0, 0, 0, 0];
  const collapse = (a, b) => {
    const ts = edges.get(key(a, b));
    if (!okEdge(ts) || tm[ts[0]] !== tm[ts[1]]) return false;
    const ring = [...new Set([...(vt[a] || []), ...(vt[b] || [])])];
    const mat = tm[ts[0]];
    nrm(ts[0], n1);
    const nbA = new Set(), nbB = new Set();
    let ca = -1, cb = -1;
    for (const t of ring) {
      if (!tok[t] || tm[t] !== mat) return false;
      nrm(t, n2); if (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < FLAT_MERGE) return false;
      for (let k = 0; k < 3; k++) {
        const v = tv[3 * t + k], w = tv[3 * t + (k + 1) % 3];
        if ((v === a || v === b || w === a || w === b) && edges.get(key(v, w))?.length !== 2) return false; // (an open edge or more than two faces)
        if (v === a) { if (ca < 0) ca = tc[3 * t + k]; else if (ca !== tc[3 * t + k]) return false; } // (a seam)
        if (v === b) { if (cb < 0) cb = tc[3 * t + k]; else if (cb !== tc[3 * t + k]) return false; }
      }
      for (let k = 0; k < 3; k++) { const v = tv[3 * t + k]; if (v === a) { nbA.add(tv[3 * t + (k + 1) % 3]); nbA.add(tv[3 * t + (k + 2) % 3]); } if (v === b) { nbB.add(tv[3 * t + (k + 1) % 3]); nbB.add(tv[3 * t + (k + 2) % 3]); } }
    }
    let common = 0; for (const v of nbA) if (v !== b && nbB.has(v)) common++;
    if (common !== 2) return false; // (it would fold the mesh onto itself)
    const mid = [(P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2];
    for (const v of [...nbA, ...nbB]) if (v !== a && v !== b && Math.hypot(P[3 * v] - mid[0], P[3 * v + 1] - mid[1], P[3 * v + 2] - mid[2]) > hi) return false;
    for (const t of ring) {
      if (t === ts[0] || t === ts[1]) continue;
      nrm(t, n1); const has = cornerOf(t, a) >= 0 ? a : b;
      nrm(t, n2, has, mid);
      if (n2[3] <= 1e-12 || n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < 0.7) return false; // (it would flip over)
    }
    mixInto(ca, cb); // (the corners at a: in the middle now)
    P[3 * a] = mid[0]; P[3 * a + 1] = mid[1]; P[3 * a + 2] = mid[2];
    for (const t of [...ts]) { remTri(t); alive[t] = false; }
    for (const t of [...(vt[b] || [])]) { remTri(t); const i = cornerOf(t, b); tv[i] = a; tc[i] = ca; addTri(t); }
    return true;
  };

  // turn the diagonal a–b of two flat triangles when the other one is better (Delaunay: their far angles < 180°)
  const ang = (o, p, q) => { const ux = P[3 * p] - P[3 * o], uy = P[3 * p + 1] - P[3 * o + 1], uz = P[3 * p + 2] - P[3 * o + 2], wx = P[3 * q] - P[3 * o], wy = P[3 * q + 1] - P[3 * o + 1], wz = P[3 * q + 2] - P[3 * o + 2]; const l = Math.hypot(ux, uy, uz) * Math.hypot(wx, wy, wz); return l > 0 ? Math.acos(Math.max(-1, Math.min(1, (ux * wx + uy * wy + uz * wz) / l))) : 0; };
  const flip = (e) => {
    const ts = edges.get(e);
    if (!okEdge(ts) || tm[ts[0]] !== tm[ts[1]]) return false;
    const [t1, t2] = ts;
    let k = 0; const a0 = Math.floor(e / SH), b0 = e - a0 * SH;
    for (; k < 3; k++) { const v = tv[3 * t1 + k], w = tv[3 * t1 + (k + 1) % 3]; if ((v === a0 && w === b0) || (v === b0 && w === a0)) break; }
    if (k === 3) return false;
    const a = tv[3 * t1 + k], b = tv[3 * t1 + (k + 1) % 3], c = tv[3 * t1 + (k + 2) % 3];
    let d = -1; for (let j = 0; j < 3; j++) { const v = tv[3 * t2 + j]; if (v !== a && v !== b) d = v; }
    if (d < 0 || d === c || edges.has(key(c, d))) return false;
    const ia1 = cornerOf(t1, a), ib1 = cornerOf(t1, b), ia2 = cornerOf(t2, a), ib2 = cornerOf(t2, b);
    if (tc[ia1] !== tc[ia2] || tc[ib1] !== tc[ib2]) return false; // (a seam along it)
    nrm(t1, n1); nrm(t2, n2);
    if (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < FLAT_FLIP) return false;
    if (ang(c, a, b) + ang(d, a, b) <= Math.PI + 1e-3) return false; // (already good)
    const cc = tc[cornerOf(t1, c)], cd = tc[cornerOf(t2, d)], ca = tc[ia1], cb = tc[ib1];
    remTri(t1); remTri(t2);
    tv[3 * t1] = c; tv[3 * t1 + 1] = a; tv[3 * t1 + 2] = d; tc[3 * t1] = cc; tc[3 * t1 + 1] = ca; tc[3 * t1 + 2] = cd;
    tv[3 * t2] = d; tv[3 * t2 + 1] = b; tv[3 * t2 + 2] = c; tc[3 * t2] = cd; tc[3 * t2 + 1] = cb; tc[3 * t2 + 2] = cc;
    nrm(t1, n2); const bad1 = n2[3] <= 1e-12 || n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < 0.9;
    nrm(t2, n2); const bad2 = n2[3] <= 1e-12 || n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < 0.9;
    if (bad1 || bad2) { // (not a convex pair: back as it was)
      tv[3 * t1] = a; tv[3 * t1 + 1] = b; tv[3 * t1 + 2] = c; tc[3 * t1] = ca; tc[3 * t1 + 1] = cb; tc[3 * t1 + 2] = cc;
      tv[3 * t2] = b; tv[3 * t2 + 1] = a; tv[3 * t2 + 2] = d; tc[3 * t2] = cb; tc[3 * t2 + 1] = ca; tc[3 * t2 + 2] = cd;
      addTri(t1); addTri(t2); return false;
    }
    addTri(t1); addTri(t2);
    return true;
  };

  let changed = 0;
  for (let r = 0; r < ROUNDS; r++) {
    const base = r / ROUNDS, part = 1 / ROUNDS;
    yield [`Splitting long edges (round ${r + 1} of ${ROUNDS})…`, base];
    const long = [];
    for (const [e, l] of edges) { if (!okEdge(l) && !(l.length === 1 && tok[l[0]])) continue; const a = Math.floor(e / SH), b = e - a * SH, d = len(a, b); if (d > hi) long.push([d, a, b]); }
    long.sort((x, y) => y[0] - x[0]);
    for (const [, a, b] of long) { if (alive.length > budget) break; if (edges.has(key(a, b)) && len(a, b) > hi && split(a, b)) changed++; }
    yield [`Merging short edges (round ${r + 1} of ${ROUNDS})…`, base + part * 0.4];
    const short = [];
    for (const [e, l] of edges) { if (!okEdge(l)) continue; const a = Math.floor(e / SH), b = e - a * SH, d = len(a, b); if (d < lo) short.push([d, a, b]); }
    short.sort((x, y) => x[0] - y[0]);
    for (const [, a, b] of short) if (edges.has(key(a, b)) && len(a, b) < lo && collapse(a, b)) changed++;
    yield [`Turning slivers (round ${r + 1} of ${ROUNDS})…`, base + part * 0.7];
    for (let f = 0; f < 3; f++) { let n = 0; for (const e of [...edges.keys()]) if (flip(e)) n++; changed += n; if (!n) break; }
    if (alive.length > budget) break;
  }
  if (!changed) return null;
  yield ['Building the mesh…', 0.97];
  // out: one vertex per (point, corner row); triangles by material
  const order = [];
  for (let t = 0; t < alive.length; t++) if (alive[t]) order.push(t);
  order.sort((x, y) => tm[x] - tm[y] || x - y);
  const vid = new Map(), pos = [], outs = store.map(() => []), idx = [];
  for (const t of order) for (let k = 0; k < 3; k++) {
    const v = tv[3 * t + k], c = tc[3 * t + k], kk = v * SH + c;
    let o = vid.get(kk);
    if (o === undefined) {
      o = pos.length / 3; vid.set(kk, o); pos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
      store.forEach((st, j) => { for (let q = 0; q < st.s; q++) outs[j].push(st.arr[c * st.s + q]); });
    }
    idx.push(o);
  }
  const attributes = { position: new THREE.Float32BufferAttribute(pos, 3) };
  store.forEach((st, j) => {
    const at = new THREE.Float32BufferAttribute(outs[j], st.s);
    if (st.normal) for (let i = 0; i < at.count; i++) { const x = at.getX(i), y = at.getY(i), z = at.getZ(i), l = Math.hypot(x, y, z) || 1; at.setXYZ(i, x / l, y / l, z / l); }
    attributes[st.k] = at;
  });
  const groups = [];
  if (geom.groups?.length) for (let i = 0; i < order.length;) { let j = i; while (j < order.length && tm[order[j]] === tm[order[i]]) j++; groups.push({ start: i * 3, count: (j - i) * 3, materialIndex: tm[order[i]] }); i = j; }
  const index = new THREE.BufferAttribute(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1);
  return { attributes, index, groups, before: F0, after: order.length };
}

