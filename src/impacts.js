// What hits do to the shape of things in walk mode (the Gun's balls, a Bendable thing dropped from a height):
// - shatter (Breakable): the faces around the hit point come off the mesh, each a loose piece of its own (not
//   glued to the faces beside it) that falls and tumbles (walkphys.js addPiece); many small faces go in clumps;
// - dent (Bendable): the surface around the point is pushed in along the hit, softly to its edge (no point is
//   added; the texture stretches with it).
// A mesh gets a geometry of its own for this (the file's is kept), and leaving walk mode puts every one back —
// like loose things, none of it is saved or in the undo history.
import * as THREE from 'three';
import { piecesPerBreak, piecesAtOnce } from './physquality.js';

const _tri = new THREE.Triangle();
const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _inv = new THREE.Matrix4(), _d = new THREE.Vector3(), _m3 = new THREE.Matrix3();

export class Impacts {
  constructor(app) {
    this.app = app;
    this.orig = new Map(); // mesh → the geometry it had before walk-mode hits
    this.ownPoints = new Set(); // meshes whose points are a copy (dented)
    this.hidden = new Set();    // edge lines hidden on shattered shapes
    this.shattered = false;
  }

  /** Remember the mesh's geometry the first time (to put back); with points: its points its own to move. */
  own(mesh, points) {
    if (!this.orig.has(mesh)) this.orig.set(mesh, mesh.geometry);
    if (points && !this.ownPoints.has(mesh)) { // (the file's points may be shared: a copy of them, in a geometry of its own)
      const g0 = mesh.geometry, g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(g0.attributes)) g.setAttribute(k, k === 'position' || k === 'normal' ? a.clone() : a);
      if (g0.index) g.setIndex(g0.index);
      for (const gr of g0.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
      g.userData = keepKeys(g0.userData);
      mesh.geometry = g;
      this.ownPoints.add(mesh);
    }
    return mesh.geometry;
  }

  /**
   * Shatter mesh around world point p (radius r, world): its faces there come off. Returns the pieces as
   * [{ geometry (world positions minus centre), centre, points (for the hull, minus centre), normal, area, material }].
   */
  shatter(mesh, faceIndex, p, r, box = null) { // (box: a world Box3 — the faces that touch it come off instead)
    const g0 = mesh.geometry, P = g0.attributes.position;
    if (!P) return [];
    const I = g0.index, F = (I ? I.count : P.count) / 3;
    mesh.updateWorldMatrix(true, false);
    _inv.copy(mesh.matrixWorld).invert();
    const lp = _v.copy(p).applyMatrix4(_inv), s = Math.max(1e-6, mesh.matrixWorld.getMaxScaleOnAxis()), lr = r / s, lr2 = lr * lr;
    const vi = (f, k) => (I ? I.getX(3 * f + k) : 3 * f + k);
    const off = new Uint8Array(F), list = [];
    for (let f = 0; f < F; f++) {
      _a.fromBufferAttribute(P, vi(f, 0)); _b.fromBufferAttribute(P, vi(f, 1)); _c.fromBufferAttribute(P, vi(f, 2));
      if (box) {
        _tri.set(_a.applyMatrix4(mesh.matrixWorld), _b.applyMatrix4(mesh.matrixWorld), _c.applyMatrix4(mesh.matrixWorld));
        if (box.intersectsTriangle(_tri)) { off[f] = 1; list.push(f); }
        continue;
      }
      const cx = (_a.x + _b.x + _c.x) / 3 - lp.x, cy = (_a.y + _b.y + _c.y) / 3 - lp.y, cz = (_a.z + _b.z + _c.z) / 3 - lp.z;
      if (f === faceIndex || cx * cx + cy * cy + cz * cz < lr2) { off[f] = 1; list.push(f); }
    }
    if (!list.length) return [];
    // clumps: one piece per face, or per cell of a grid when there are many
    const groups = new Map();
    const busy = this.app?.walkPhys?.pieces?.length || 0, most = piecesPerBreak(), cap = piecesAtOnce(), MAXP = busy > cap * 0.4 ? Math.max(4, most / 4) : busy > cap * 0.15 ? Math.max(6, most / 2) : most; // (Physics quality; many pieces flying already: fewer, bigger ones)
    if (list.length <= MAXP) list.forEach((f) => groups.set(f, [f]));
    else {
      const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate();
      for (const f of list) { _a.fromBufferAttribute(P, vi(f, 0)); lo.min(_a); hi.max(_a); }
      const ext = Math.max(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z, 1e-6);
      const cell = Math.min(box ? Infinity : lr / 2.2, ext / Math.sqrt(MAXP / 2)); // (crushing: no radius, by the patch alone) // (about MAXP clumps, however big the patch)
      for (const f of list) {
        _a.fromBufferAttribute(P, vi(f, 0)); _b.fromBufferAttribute(P, vi(f, 1)); _c.fromBufferAttribute(P, vi(f, 2));
        _n.copy(_a).add(_b).add(_c).divideScalar(3);
        const k = `${Math.floor(_n.x / cell)},${Math.floor(_n.y / cell)},${Math.floor(_n.z / cell)}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(f);
      }
    }
    // the pieces (world space, around their centre)
    const mats = Array.isArray(mesh.material) ? mesh.material : null, nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const groupOf = (f) => (g0.groups || []).find((gr) => 3 * f >= gr.start && 3 * f < gr.start + gr.count);
    const N = g0.attributes.normal, UV = g0.attributes.uv, C = g0.attributes.color;
    const pieces = [];
    for (const faces of groups.values()) {
      const n = faces.length * 3, pos = new Float32Array(n * 3), nor = N ? new Float32Array(n * 3) : null, uv = UV ? new Float32Array(n * 2) : null, col = C ? new Float32Array(n * C.itemSize) : null;
      const centre = new THREE.Vector3(), normal = new THREE.Vector3();
      let area = 0, j = 0;
      for (const f of faces) {
        for (let k = 0; k < 3; k++, j++) {
          const v = vi(f, k);
          _a.fromBufferAttribute(P, v).applyMatrix4(mesh.matrixWorld); pos.set([_a.x, _a.y, _a.z], 3 * j); centre.add(_a);
          if (nor) { _n.fromBufferAttribute(N, v).applyMatrix3(nm).normalize(); nor.set([_n.x, _n.y, _n.z], 3 * j); }
          if (uv) uv.set([UV.getX(v), UV.getY(v)], 2 * j);
          if (col) for (let c = 0; c < C.itemSize; c++) col[C.itemSize * j + c] = C.getComponent(v, c);
        }
        _a.fromArray(pos, 3 * (j - 3)); _b.fromArray(pos, 3 * (j - 2)); _c.fromArray(pos, 3 * (j - 1));
        const fn = _b.sub(_a).cross(_c.sub(_a)); area += fn.length() / 2; normal.add(fn);
      }
      centre.divideScalar(n);
      for (let i = 0; i < n; i++) { pos[3 * i] -= centre.x; pos[3 * i + 1] -= centre.y; pos[3 * i + 2] -= centre.z; }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      if (nor) geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); else geo.computeVertexNormals();
      if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, C.itemSize));
      const gr = mats ? groupOf(faces[0]) : null;
      pieces.push({ geometry: geo, centre, points: pos, normal: normal.normalize(), area, material: mats ? mats[gr?.materialIndex ?? 0] || mats[0] : mesh.material });
    }
    // the mesh without them (its points and attributes stay shared: only which faces are drawn changes)
    this.own(mesh, false);
    const keep = new Uint32Array((F - list.length) * 3);
    const groups2 = [];
    let w = 0;
    const ranges = g0.groups?.length ? g0.groups : [{ start: 0, count: F * 3, materialIndex: undefined }];
    for (const gr of ranges) {
      const start = w;
      for (let f = gr.start / 3, e = Math.min(F, (gr.start + gr.count) / 3); f < e; f++) if (!off[f]) { keep[w++] = vi(f, 0); keep[w++] = vi(f, 1); keep[w++] = vi(f, 2); }
      if (gr.materialIndex !== undefined) groups2.push([start, w - start, gr.materialIndex]);
    }
    const lost = (this.lost ||= new Map()).get(mesh) || []; // (the faces that went, as point triples: physics.js patchCollider)
    for (const f of list) lost.push(vi(f, 0), vi(f, 1), vi(f, 2));
    this.lost.set(mesh, lost);
    const g = new THREE.BufferGeometry();
    for (const [k, a] of Object.entries(g0.attributes)) g.setAttribute(k, a);
    g.setIndex(new THREE.BufferAttribute(keep.subarray(0, w), 1));
    for (const [st, c, m] of groups2) g.addGroup(st, c, m);
    g.userData = keepKeys(g0.userData);
    g.computeBoundingSphere(); g.computeBoundingBox();
    mesh.geometry = g;
    for (const c of mesh.children) if (c.userData.primWire && c.visible) { c.visible = false; this.hidden.add(c); } // (a shape's edge lines: of the whole shape)
    this.shattered = true;
    return pieces;
  }

  /** Dent mesh at world point p, pushed along world direction dir by depth (m), fading out at radius r (m). */
  dent(mesh, p, dir, depth, r) {
    const g = this.own(mesh, true), P = g.attributes.position;
    if (!P) return;
    (this.moved ||= new Set()).add(mesh); // (its points moved: physics.js patchCollider)
    mesh.updateWorldMatrix(true, false);
    _inv.copy(mesh.matrixWorld).invert();
    const s = Math.max(1e-6, mesh.matrixWorld.getMaxScaleOnAxis());
    const lp = _v.copy(p).applyMatrix4(_inv), ld = _n.copy(dir).transformDirection(_inv), lr = r / s, lr2 = lr * lr;
    const ldep = Math.min(depth / s, lr * 0.5); // (a dent is never deeper than half as wide)
    if (!(ldep > 0) || !Number.isFinite(lr) || !Number.isFinite(lp.x) || !Number.isFinite(ld.x)) return;
    const lim = this.limit(mesh);
    // each point stays within 0.6 × the dent's radius of where it was when walking began, however many hits land on
    // it: hit after hit on the same spot used to pull single points metres out (long spikes; their broken-off pieces'
    // huge collision shapes then smashed everything around)
    const O = this.orig.get(mesh)?.attributes.position, far = r * 0.6, lin = _m3.setFromMatrix4(mesh.matrixWorld); // (far: in metres)
    let moved = 0;
    for (let i = 0; i < P.count; i++) {
      const dx = P.getX(i) - lp.x, dy = P.getY(i) - lp.y, dz = P.getZ(i) - lp.z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= lr2) continue;
      const t = 1 - d2 / lr2, w = t * t * ldep;
      _a.set(P.getX(i) + ld.x * w, P.getY(i) + ld.y * w, P.getZ(i) + ld.z * w).clamp(lim.min, lim.max); // (never more than twice its size)
      if (O && O.count === P.count) {
        _b.set(O.getX(i), O.getY(i), O.getZ(i));
        _c.subVectors(_a, _b);
        const l = _d.copy(_c).applyMatrix3(lin).length(); // (how far in the world: a stretched mesh's axes differ)
        if (l > far) _a.copy(_b).addScaledVector(_c, far / l);
      }
      P.setXYZ(i, _a.x, _a.y, _a.z);
      moved++;
    }
    if (!moved) return;
    P.needsUpdate = true;
    if (g.attributes.normal) g.computeVertexNormals();
    g.computeBoundingSphere(); g.computeBoundingBox();
  }

  /**
   * How far mesh's points may go (its own space): its box as it came into walk mode, twice as big around the same
   * centre — however hard the hits, it never grows past twice its size. A flat side (thinner than a quarter of its
   * biggest) may still dent to half its biggest size, so a sheet can bend.
   */
  limit(mesh) {
    let l = (this.limits ||= new Map()).get(mesh);
    if (!l) {
      const g0 = this.orig.get(mesh) || mesh.geometry;
      if (!g0.boundingBox) g0.computeBoundingBox();
      const c = g0.boundingBox.getCenter(new THREE.Vector3()), sz = g0.boundingBox.getSize(new THREE.Vector3()), big = Math.max(sz.x, sz.y, sz.z);
      const half = new THREE.Vector3(Math.max(sz.x, big / 4), Math.max(sz.y, big / 4), Math.max(sz.z, big / 4)); // (2 × size: half of it each way from the centre)
      l = { min: c.clone().sub(half), max: c.clone().add(half) };
      this.limits.set(mesh, l);
    }
    return l;
  }

  /** Leaving walk mode: every mesh gets its geometry back. Returns whether faces had come off (rebuild the collision). */
  restore() {
    for (const [mesh, g] of this.orig) { if (mesh.geometry !== g) { mesh.geometry.dispose?.(); mesh.geometry = g; } }
    this.orig.clear(); this.ownPoints.clear();
    this.lost?.clear(); this.moved?.clear(); this.limits?.clear();
    for (const c of this.hidden) c.visible = true;
    this.hidden.clear();
    const s = this.shattered;
    this.shattered = false;
    return s;
  }
}

/** The keys a geometry is saved by (not its polygons: the faces are not the file's any more). */
function keepKeys(ud = {}) {
  const out = {};
  for (const k of ['saveKey', 'paintKey']) if (ud[k]) out[k] = ud[k];
  return out;
}
