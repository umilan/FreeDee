// Slide (mesh edit): a copy of an edge slides into one of the two faces beside it, splitting that face in two —
// no ring of new faces round the mesh, just one new edge. The new edge's ends run along the face's two sides that
// meet the edge (the same share of each side); the faces on the far side of those sides take the new point into
// their side (no gaps). Drag the dot on the edge one way or the other: into either face; Shift: the gizmo's steps. Release keeps it (one ⌘Z),
// Esc takes it back; the new edge stays selected.
import * as THREE from 'three';
import { quadInfo, quadOfTriangle } from './primitives.js';
import { geomState, setGeomState } from './geomstate.js';
import { axisAt, shiftStep } from './meshops.js';
import { formatLen } from './scale.js';

const ek = (a, b) => (a < b ? a * 4194304 + b : b * 4194304 + a);

/** The mesh's faces as vertex loops (a polygon as one) with their welded points, triangles and material. */
function faceList(geom, gid) {
  const I = geom.index.array, nI = geom.index.count, qi = quadInfo(geom), out = [], byQ = new Map();
  const mat = (t) => { for (const g of geom.groups) if (3 * t >= g.start && 3 * t < g.start + g.count) return g.materialIndex ?? 0; return 0; };
  for (let t = 0; t < nI / 3; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const qn = quadOfTriangle(qi, a, b, c);
    if (qn >= 0) {
      let f = byQ.get(qn);
      if (!f) { f = { v: [...qi.p[qn]], tris: [], mat: mat(t) }; byQ.set(qn, f); out.push(f); }
      f.tris.push(t);
      continue;
    }
    out.push({ v: [a, b, c], tris: [t], mat: mat(t) });
  }
  for (const f of out) f.g = f.v.map((v) => gid[v]);
  return out;
}

/** The faces on edge a b of the face list: [{ f, k }] with f.g[k] → f.g[k+1] being the edge (either way). */
function facesOn(F, a, b) {
  const out = [];
  for (const f of F) {
    const n = f.g.length;
    for (let k = 0; k < n; k++) {
      const p = f.g[k], q = f.g[(k + 1) % n];
      if ((p === a && q === b) || (p === b && q === a)) { out.push({ f, k }); break; }
    }
  }
  return out;
}

/** Ear-clip a vertex loop (positions from Pa), keeping its winding: triangle corner indices. */
function clip(L, Pa) {
  if (L.length === 3) return [L[0], L[1], L[2]];
  if (L.length === 4) return [L[0], L[1], L[2], L[0], L[2], L[3]];
  const P = L.map((v) => new THREE.Vector3().fromBufferAttribute(Pa, v)), n = new THREE.Vector3();
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y); }
  n.normalize();
  const u = P[1].clone().sub(P[0]); u.addScaledVector(n, -u.dot(n)).normalize();
  const w = n.clone().cross(u);
  const P2 = P.map((p) => new THREE.Vector2(p.dot(u), p.dot(w)));
  const out = [];
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(P2, [])) {
    const s = (P2[b].x - P2[a].x) * (P2[c].y - P2[a].y) - (P2[c].x - P2[a].x) * (P2[b].y - P2[a].y);
    if (s >= 0) out.push(L[a], L[b], L[c]); else out.push(L[a], L[c], L[b]);
  }
  return out;
}

/**
 * The handle for Slide on edge a b (welded points): { axis: { o, n }, groups, type } in the scene, or null. The axis
 * runs from the second face into the first (a lone face: into it).
 */
export function slideHandle(handle, d, a, b) {
  const vs = handle.app.vsel, M = vs.mesh.matrixWorld, F = vs.elements(d).faces, fs = handle.edgeFaces(d).get(ek(a, b));
  if (!fs || !fs.length || fs.length > 2) return null;
  const n1 = handle.inward(d, F[fs[0]], a, b, M);
  const n = fs.length === 2 ? n1.clone().sub(handle.inward(d, F[fs[1]], a, b, M)) : n1.clone();
  if (n.lengthSq() < 1e-8) return null;
  const mid = handle.at(d, a, M).add(handle.at(d, b, M)).multiplyScalar(0.5);
  return { kind: 'dot', axis: { o: mid, n: n.normalize() }, groups: [a, b], type: 'edge', d, slide: [a, b] };
}

/** Slide a copy of edge [a, b] (welded points) into a face beside it, following the drag along opts.axis. */
export function slideEdge(app, drag, opts) {
  const vs = app.vsel;
  vs.syncMesh();
  const d = vs.data();
  if (!d || !opts?.edge || !opts.axis || app.gizmo?.drag || vs._extrude) return;
  const geom = d.geom, mesh = vs.mesh, gid = d.gid, [ga, gb] = opts.edge;
  const F = faceList(geom, gid), on = facesOn(F, ga, gb);
  if (!on.length || on.length > 2) { app.toast('Slide: this edge needs one or two faces beside it', '', 1600); return; }
  mesh.updateWorldMatrix(true, false);
  const M = mesh.matrixWorld.clone(), Pa0 = geom.attributes.position;
  const W = (v) => new THREE.Vector3().fromBufferAttribute(Pa0, v).applyMatrix4(M);
  const before = geomState(geom), selBefore = vs.selectedVerts(d);
  // each side: the face, its corners A (at ga… as the face runs) and B, and D / C (the far ends of the sides from A / B)
  const sides = on.map(({ f, k }) => {
    const n = f.g.length, i0 = k, i1 = (k + 1) % n, iD = (i0 + n - 1) % n, iC = (i1 + 1) % n;
    const sA = W(f.v[iD]).sub(W(f.v[i0])).dot(opts.axis.n), sB = W(f.v[iC]).sub(W(f.v[i1])).dot(opts.axis.n);
    return { f, i0, i1, iD, iC, reach: (sA + sB) / 2 }; // how far along the axis the sides go (its sign: which way the face is)
  });
  const built = new Map(); // side → { state, adds: [{ v, va, vb }] }
  const build = (s) => {
    if (built.has(s)) return built.get(s);
    const { f, i0, i1, iD, iC } = s, n = f.g.length;
    const A = f.g[i0], B = f.g[i1], C = f.g[iC], Dg = f.g[iD];
    // the faces across the sides A–D and B–C take the new points into their side
    const nb = (p, q) => facesOn(F, p, q).find((x) => x.f !== f) || null;
    const nAD = Dg !== A ? nb(A, Dg) : null, nBC = C !== B ? nb(B, C) : null;
    const nv0 = geom.attributes.position.count, adds = [], key = new Map();
    const newV = (va, vb) => { // a point on the side va → vb (its own copy for each face, shared where the faces share corners)
      const kk = `${va}:${vb}`;
      if (key.has(kk)) return key.get(kk);
      const v = nv0 + adds.length;
      adds.push({ v, va, vb });
      key.set(kk, v);
      return v;
    };
    const P_ = newV(f.v[i0], f.v[iD]), Q_ = newV(f.v[i1], f.v[iC]);
    const loops = []; // [vertex loop, material]
    loops.push([[f.v[i0], f.v[i1], Q_, P_], f.mat]);
    const rest = [Q_]; for (let k = iC; ; k = (k + 1) % n) { rest.push(f.v[k]); if (k === iD) break; } rest.push(P_);
    loops.push([rest, f.mat]);
    const changed = new Set([f]);
    const insert = (x, p, q, nvv) => { // put the new point into face x between its corners at p and q (welded)
      const L = [], m = x.f.g.length;
      for (let k = 0; k < m; k++) {
        L.push(x.f.v[k]);
        const g0 = x.f.g[k], g1 = x.f.g[(k + 1) % m];
        if ((g0 === p && g1 === q) || (g0 === q && g1 === p)) { const vp = x.f.v[k], vq = x.f.v[(k + 1) % m]; L.push(g0 === p ? newV(vp, vq) : newV(vq, vp)); }
      }
      return L;
    };
    // a neighbour on both sides (a triangle's two sides lead to the same face) gets both points
    const nbs = new Map();
    if (nAD) nbs.set(nAD.f, [[A, Dg]]);
    if (nBC) { const l = nbs.get(nBC.f) || []; l.push([B, C]); nbs.set(nBC.f, l); }
    for (const [nf, list] of nbs) {
      let x = { f: nf };
      for (const [p, q] of list) { const L = insert(x, p, q); x = { f: { v: L, g: L.map((v) => (v >= nv0 ? -1 - v : gid[v])) } }; }
      loops.push([x.f.v, nf.mat]); changed.add(nf);
    }
    // new attributes (room for the new points), placed half way for the triangulation
    const nv = nv0 + adds.length, attrs = {};
    for (const [name, at] of Object.entries(geom.attributes)) {
      const arr = new at.array.constructor(nv * at.itemSize);
      arr.set(at.array.subarray(0, nv0 * at.itemSize));
      attrs[name] = new THREE.BufferAttribute(arr, at.itemSize, at.normalized);
    }
    const place = (t) => {
      for (const { v, va, vb } of adds) for (const at of Object.values(attrs)) {
        const w = at.itemSize, A2 = at.array;
        for (let q = 0; q < w; q++) A2[v * w + q] = A2[va * w + q] + (A2[vb * w + q] - A2[va * w + q]) * t;
      }
      for (const at of Object.values(attrs)) at.needsUpdate = true;
      if (attrs.normal) for (const { v } of adds) { const N = attrs.normal; const x = N.getX(v), y = N.getY(v), z = N.getZ(v), l = Math.hypot(x, y, z) || 1; N.setXYZ(v, x / l, y / l, z / l); }
    };
    place(0.5);
    // the index: the other faces' triangles, then the new faces' (each in its material's group)
    const gone = new Set(); for (const x of changed) for (const t of x.tris) gone.add(t);
    const I = geom.index.array, nI = geom.index.count, add = new Map();
    for (const [L, m] of loops) { let l = add.get(m); if (!l) add.set(m, (l = [])); l.push(...clip(L, attrs.position)); }
    const keep = [], groups = [];
    const ranges = geom.groups.length ? geom.groups : [{ start: 0, count: nI, materialIndex: 0 }];
    for (const r of ranges) {
      const st = keep.length;
      for (let t = r.start / 3; t < Math.min(nI, r.start + r.count) / 3; t++) if (!gone.has(t)) keep.push(I[3 * t], I[3 * t + 1], I[3 * t + 2]);
      const m = r.materialIndex ?? 0, x = add.get(m);
      if (x) { keep.push(...x); add.delete(m); }
      groups.push({ start: st, count: keep.length - st, materialIndex: m });
    }
    for (const [m, x] of add) { const st = keep.length; keep.push(...x); groups.push({ start: st, count: x.length, materialIndex: m }); }
    // polygons: the changed faces' old ones go, the new loops of four corners or more come
    const goneV = [...changed].map((x) => new Set(x.v));
    const old = [];
    const q0 = geom.userData.quads, g0 = geom.userData.ngons;
    if (q0) for (let i = 0; i + 3 < q0.length; i += 4) old.push([q0[i], q0[i + 1], q0[i + 2], q0[i + 3]]);
    if (g0) for (let i = 0; i < g0.length;) { const c = g0[i]; old.push(Array.from(g0.slice(i + 1, i + 1 + c))); i += c + 1; }
    const polys = old.filter((L) => !goneV.some((S) => L.every((v) => S.has(v)))).concat(loops.map(([L]) => L).filter((L) => L.length >= 4));
    const quads = [], ngons = [];
    for (const L of polys) { if (L.length === 4) quads.push(...L); else ngons.push(L.length, ...L); }
    const state = {
      attrs, index: new THREE.BufferAttribute(new (nv > 65535 ? Uint32Array : Uint16Array)(keep), 1),
      groups: geom.groups.length ? groups : [], quads: quads.length ? quads : undefined, ngons: ngons.length ? ngons : undefined,
    };
    const r = { state, place, edge: [P_, Q_] };
    built.set(s, r);
    return r;
  };
  // the drag: along the axis, how far the pointer is → the share of the sides; its sign picks the face
  const st = vs._extrude = { t: 0, side: null };
  const t0 = axisAt(app, opts.axis, drag.clientX, drag.clientY);
  const tip = document.createElement('div');
  tip.className = 'gizmo-tip';
  document.body.appendChild(tip);
  const show = (x, y) => { tip.innerHTML = `<span class="gt-note">Slide</span><span class="gt-item">${Math.round(st.t * 100)}%</span><span class="gt-note">either way: into either face · Shift: steps of ${formatLen(shiftStep(app))} · release · Esc</span>`; tip.style.left = `${x + 16}px`; tip.style.top = `${y + 16}px`; };
  show(drag.clientX, drag.clientY);
  const move = (e) => {
    let s = axisAt(app, opts.axis, e.clientX, e.clientY) - t0;
    if (e.shiftKey) { const step = shiftStep(app); s = Math.round(s / step) * step; } // Shift: the gizmo's step (distance from the edge)
    const side = sides.find((x) => Math.sign(x.reach) === Math.sign(s) && Math.abs(x.reach) > 1e-9) || null;
    if (side !== st.side) {
      st.side = side;
      if (side) { setGeomState(geom, build(side).state); } else setGeomState(geom, before);
      vs.changed(geom);
    }
    st.t = side ? Math.min(0.98, Math.abs(s / side.reach)) : 0;
    if (side) { build(side).place(Math.max(1e-4, st.t)); geom.computeBoundingSphere(); vs.changed(geom); }
    opts.onDist?.(side ? side.reach * st.t : 0);
    show(e.clientX, e.clientY);
  };
  let watch = 0;
  const finish = (ok) => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true);
    window.removeEventListener('keydown', key, true); clearInterval(watch);
    tip.remove();
    vs._extrude = null;
    const done = ok && st.side && st.t >= 0.005;
    opts.onEnd?.(done);
    if (!done) { if (st.side) { setGeomState(geom, before); vs.changed(geom); } vs.selectVerts(selBefore); if (ok === false) app.toast('Slide cancelled', '', 900); return; }
    const after = geomState(geom), edge = built.get(st.side).edge;
    vs.changed(geom);
    vs.selectVerts(edge);
    if (app.meshEdit) { vs.selType = 'edge'; app.updateToolbarState(); }
    vs.recordSel?.();
    const undo = () => {
      setGeomState(geom, before); vs.changed(geom);
      if (vs.mesh?.geometry === geom) vs.selectVerts(selBefore);
      app.toast('Slide undone', '', 1000);
      return () => { setGeomState(geom, after); vs.changed(geom); if (vs.mesh?.geometry === geom) vs.selectVerts(edge); app.toast('Slide redone', '', 1000); return undo; };
    };
    app.pushUndo({ undo });
    app.renderSelection?.();
    app.toast(`Slide · ${Math.round(st.t * 100)}% — the new edge is selected · ⌘Z undoes`, '', 1800);
  };
  const up = (e) => { if (e.pointerId === drag.pointerId) { e.preventDefault(); e.stopImmediatePropagation(); finish(true); } };
  const key = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
  window.addEventListener('keydown', key, true);
  watch = setInterval(() => { if (!app.meshEdit || (vs.mesh?.geometry !== geom)) finish(false); }, 200);
}
