// Face Shaper (mesh edit): a shape in the middle of each selected face — a circle, a square or an N-gon, flat in
// the face — joined to the face's sides. Each side of the face becomes one face reaching to the part of the shape
// that faces it (a quad where they line up), so the faces next door are not touched. The shape itself is a new
// face and stays selected (ready for Extrude or Inset: a hole, a boss, a button). Settings (right panel): Shape,
// Segments / Sides, Size (a share of the way to the nearest side) and Rotation. Changing a setting right after
// re-makes it (still one ⌘Z).
import * as THREE from 'three';
import { settings, setSetting } from './settings.js';
import { faceMask } from './elemsel.js';
import { geomState, setGeomState } from './geomstate.js';

/** Newell's normal of a loop of points. */
function newell(P) {
  const n = new THREE.Vector3();
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n;
}

/** Polygons stored on the geometry (vertex loops) from its quads / ngons arrays. */
function loopsOf(quads, ngons) {
  const out = [];
  if (quads) for (let i = 0; i + 3 < quads.length; i += 4) out.push([quads[i], quads[i + 1], quads[i + 2], quads[i + 3]]);
  if (ngons) for (let i = 0; i < ngons.length;) { const n = ngons[i]; out.push(Array.from(ngons.slice(i + 1, i + 1 + n))); i += n + 1; }
  return out;
}

/** The inner shape's corner count, first angle (radians, before Rotation) and radius scale. */
function shapeSpec() {
  const k = settings.shaperShape || 'circle';
  if (k === 'square') return { n: 4, a0: Math.PI / 4, r: Math.SQRT2 }; // sides along the face's first side
  if (k === 'ngon') return { n: Math.max(3, Math.min(32, Math.round(settings.shaperSides) || 6)), a0: 0, r: 1 };
  return { n: Math.max(5, Math.min(128, Math.round(settings.shaperSegs) || 16)), a0: 0, r: 1 };
}

/** Shape the selected faces (or opts.faces: loops of welded points) — { before, after, faces, verts } or null. */
function shape(vs, opts = {}) {
  const d = vs.data(), geom = vs.mesh?.geometry;
  if (!d || !geom?.index) return null;
  let faces = opts.faces;
  if (!faces) {
    const el = vs.elements(d), fm = faceMask(vs, d);
    faces = el.faces.filter((c, i) => fm[i]);
  }
  if (!faces.length) return null;
  const before = opts.before || geomState(geom);
  const I = geom.index.array, nI = geom.index.count, Pa = geom.attributes.position;
  const spec = shapeSpec(), size = Math.max(0.02, Math.min(0.98, +settings.shaperSize || 0.5)), rot = THREE.MathUtils.degToRad(+settings.shaperRot || 0);
  const gone = new Set(), plans = [];
  const triGroup = (t) => { for (const g of geom.groups) if (t >= g.start && t < g.start + g.count) return g.materialIndex ?? 0; return 0; };
  for (const c0 of faces) {
    const inF = new Set(c0), gv = new Map(), tris = [];
    for (let t = 0; t + 2 < nI; t += 3) {
      const a = I[t], b = I[t + 1], cc = I[t + 2];
      if (gone.has(t) || !inF.has(d.gid[a]) || !inF.has(d.gid[b]) || !inF.has(d.gid[cc])) continue;
      tris.push(t);
      for (const v of [a, b, cc]) if (!gv.has(d.gid[v])) gv.set(d.gid[v], v);
    }
    if (!tris.length || c0.some((g) => !gv.has(g))) continue;
    let c = c0.slice();
    let P = c.map((g) => new THREE.Vector3().fromBufferAttribute(Pa, gv.get(g)));
    let n = newell(P);
    if (n.lengthSq() < 1e-20) continue;
    n.normalize();
    { // the loop in the faces' winding (front side): as the triangles are drawn
      const A = new THREE.Vector3().fromBufferAttribute(Pa, I[tris[0]]), B = new THREE.Vector3().fromBufferAttribute(Pa, I[tris[0] + 1]), C = new THREE.Vector3().fromBufferAttribute(Pa, I[tris[0] + 2]);
      if (B.sub(A).cross(C.sub(A)).dot(n) < 0) { c = c.reverse(); P = P.reverse(); n.negate(); }
    }
    const ctr = P.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(P.length);
    const u = P[1].clone().sub(P[0]); u.addScaledVector(n, -u.dot(n));
    if (u.lengthSq() < 1e-20) continue;
    u.normalize();
    const v = n.clone().cross(u);
    const to2 = (p) => { const q = p.clone().sub(ctr); return new THREE.Vector2(q.dot(u), q.dot(v)); };
    const P2 = P.map(to2);
    let rin = Infinity; // the way to the nearest side
    for (let i = 0; i < P2.length; i++) {
      const a = P2[i], b = P2[(i + 1) % P2.length], ab = b.clone().sub(a), t = THREE.MathUtils.clamp(-a.dot(ab) / (ab.lengthSq() || 1), 0, 1);
      rin = Math.min(rin, a.clone().addScaledVector(ab, t).length());
    }
    if (!(rin > 0)) continue;
    // the shape's corners, around the middle the same way as the face's
    const N = spec.n, R = size * rin * spec.r, a0 = (spec.a0 + rot) + (settings.shaperShape === 'square' ? 0 : Math.atan2(P2[0].y, P2[0].x));
    const step = (2 * Math.PI) / N, Q2 = [];
    for (let j = 0; j < N; j++) Q2.push(new THREE.Vector2(Math.cos(a0 + j * step) * R, Math.sin(a0 + j * step) * R));
    // each corner of the face takes the shape's corner nearest its direction (never going back)
    const K = [];
    let prev = null;
    for (let i = 0; i < P2.length; i++) {
      let th = Math.atan2(P2[i].y, P2[i].x);
      if (prev !== null) while (th < prev) th += 2 * Math.PI; // (on round the face: the angle only grows)
      prev = th;
      let k = Math.round((th - a0) / step);
      if (i > 0) k = Math.max(k, K[i - 1]);
      K.push(k);
    }
    for (let i = 1; i < K.length; i++) K[i] = Math.min(K[i], K[0] + N);
    plans.push({ c, gv, tris, n, ctr, u, v, P2, Q2, K, N, mat: triGroup(tris[0]) });
    for (const t of tris) gone.add(t);
  }
  if (!plans.length) return null;
  // new vertices: the shapes' corners (copies of a corner of their face: colour, material…), uv from the face's corners
  const nv0 = Pa.count, nNew = plans.reduce((s, p) => s + p.N, 0), nv = nv0 + nNew;
  const attrs = {};
  for (const [name, a] of Object.entries(geom.attributes)) {
    const arr = new a.array.constructor(nv * a.itemSize);
    arr.set(a.array.subarray(0, nv0 * a.itemSize));
    attrs[name] = new THREE.BufferAttribute(arr, a.itemSize, a.normalized);
  }
  const uvA = geom.attributes.uv;
  let vi = nv0;
  const newTris = new Map(), newLoops = [], innerLoops = [], innerVerts = [];
  const addTri = (m, a, b, c) => { let l = newTris.get(m); if (!l) newTris.set(m, (l = [])); l.push(a, b, c); };
  for (const p of plans) {
    const src = p.gv.get(p.c[0]);
    // uv: an affine fit of the face's corners (u, v in the face → texture uv)
    let fit = null;
    if (uvA) {
      const M = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0), bu = new THREE.Vector3(), bv = new THREE.Vector3();
      const m = M.elements;
      p.c.forEach((g, i) => {
        const x = p.P2[i].x, y = p.P2[i].y, U = uvA.getX(p.gv.get(g)), W = uvA.getY(p.gv.get(g)), r = [x, y, 1];
        for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) m[b * 3 + a] += r[a] * r[b]; }
        bu.x += x * U; bu.y += y * U; bu.z += U; bv.x += x * W; bv.y += y * W; bv.z += W;
      });
      if (Math.abs(M.determinant()) > 1e-18) { const inv = M.clone().invert(); fit = [bu.applyMatrix3(inv), bv.applyMatrix3(inv)]; }
    }
    const inner = [];
    for (const q of p.Q2) {
      for (const [name, at] of Object.entries(attrs)) { const w = at.itemSize, sa = geom.attributes[name].array; for (let k = 0; k < w; k++) at.array[vi * w + k] = sa[src * w + k]; }
      const pos = p.ctr.clone().addScaledVector(p.u, q.x).addScaledVector(p.v, q.y);
      attrs.position.setXYZ(vi, pos.x, pos.y, pos.z);
      if (attrs.normal) attrs.normal.setXYZ(vi, p.n.x, p.n.y, p.n.z);
      if (fit) attrs.uv.setXY(vi, fit[0].x * q.x + fit[0].y * q.y + fit[0].z, fit[1].x * q.x + fit[1].y * q.y + fit[1].z);
      inner.push(vi++);
    }
    innerVerts.push(...inner);
    const out = p.c.map((g) => p.gv.get(g));
    const at = (k) => inner[((k % p.N) + p.N) % p.N];
    const polys = []; // [vertex loop, its 2D points]
    for (let i = 0; i < out.length; i++) {
      const k0 = p.K[i], k1 = i + 1 < out.length ? p.K[i + 1] : p.K[0] + p.N;
      const L = [out[i], out[(i + 1) % out.length]], L2 = [p.P2[i], p.P2[(i + 1) % out.length]];
      for (let k = k1; k >= k0; k--) { L.push(at(k)); L2.push(p.Q2[((k % p.N) + p.N) % p.N]); }
      polys.push([L, L2]);
    }
    polys.push([inner, p.Q2]);
    for (const [L, L2] of polys) {
      const T = THREE.ShapeUtils.triangulateShape(L2, []);
      for (const [a, b, c] of T) {
        const s = (L2[b].x - L2[a].x) * (L2[c].y - L2[a].y) - (L2[c].x - L2[a].x) * (L2[b].y - L2[a].y);
        if (s >= 0) addTri(p.mat, L[a], L[b], L[c]); else addTri(p.mat, L[a], L[c], L[b]);
      }
      if (L.length >= 4) (L === inner ? innerLoops : newLoops).push(L);
    }
  }
  // the index: the other triangles (by material group), then each group's new faces
  const groups = [], keep = [];
  const ranges = geom.groups.length ? geom.groups : [{ start: 0, count: nI, materialIndex: 0 }];
  for (const r of ranges) {
    const st = keep.length;
    for (let t = r.start; t + 2 < Math.min(nI, r.start + r.count); t += 3) if (!gone.has(t)) keep.push(I[t], I[t + 1], I[t + 2]);
    const m = r.materialIndex ?? 0, add = newTris.get(m);
    if (add) { keep.push(...add); newTris.delete(m); }
    groups.push({ start: st, count: keep.length - st, materialIndex: m });
  }
  for (const [m, add] of newTris) { const st = keep.length; keep.push(...add); groups.push({ start: st, count: add.length, materialIndex: m }); }
  const idx = new (nv > 65535 ? Uint32Array : Uint16Array)(keep);
  // polygons: the shaped faces' old ones go, the new ones (four corners or more) come
  const goneV = plans.map((p) => new Set(p.gv.values()));
  const loops = loopsOf(geom.userData.quads, geom.userData.ngons).filter((L) => !goneV.some((S) => L.every((x) => S.has(x)))).concat(innerLoops, newLoops); // (the shapes first: a triangle goes to the first polygon holding its corners, and the ring faces hold the shape's corners too)
  const quads = [], ngons = [];
  for (const L of loops) { if (L.length === 4) quads.push(...L); else if (L.length > 4) ngons.push(L.length, ...L); }
  setGeomState(geom, { attrs, index: new THREE.BufferAttribute(idx, 1), groups: geom.groups.length ? groups : [], quads: quads.length ? quads : undefined, ngons: ngons.length ? ngons : undefined });
  vs.changed(geom);
  return { before, after: geomState(geom), faces: plans.map((p) => p.c), verts: innerVerts };
}

/** Face Shaper's settings (mesh edit panel), while the last shaping can still be adjusted — or ''. */
export function shaperHtml(vs) {
  const st = vs.app.undoStack || [], rec = vs._shaper;
  if (!rec || vs.mesh?.geometry !== rec.geom || rec.geom.index !== rec.after.index || st[st.length - 1] !== rec.entry) return '';
  const s = settings, k = s.shaperShape || 'circle';
  const seg = (id, label, title) => `<button role="radio" aria-checked="${k === id}" class="${k === id ? 'active' : ''}" data-fsh="${id}" title="${title}">${label}</button>`;
  return `<div class="paint-row"><div class="segmented paint-mode" role="radiogroup" aria-label="Shape">
      ${seg('circle', 'Circle', 'A circle (its Segments below)')}${seg('square', 'Square', 'A square, its sides along the face\'s')}${seg('ngon', 'N-gon', 'A regular polygon (its Sides below)')}</div></div>
    <div class="paint-row paint-sliders vsel-shaper">
      ${k === 'circle' ? `<label title="Corners around the circle">Segments <input type="range" data-fs="shaperSegs" min="5" max="64" step="1" value="${s.shaperSegs}"><output>${s.shaperSegs}</output></label>` : ''}
      ${k === 'ngon' ? `<label title="The polygon's sides">Sides <input type="range" data-fs="shaperSides" min="3" max="16" step="1" value="${s.shaperSides}"><output>${s.shaperSides}</output></label>` : ''}
      <label title="How big: a share of the way from the face's middle to its nearest side (Shift: 5% steps)">Size <input type="range" data-fs="shaperSize" min="0.05" max="0.95" step="0.01" value="${s.shaperSize}"><output>${Math.round(s.shaperSize * 100)}%</output></label>
      <label title="Turn the shape in the face (Shift: 15° steps)">Rotation <input type="range" data-fs="shaperRot" min="-180" max="180" step="1" value="${s.shaperRot}"><output>${s.shaperRot}°</output></label>
    </div>`;
}

/** Face Shaper (the toolbar button): shape the selected faces at once — one ⌘Z; its settings then show in the panel. */
export function makeShaper(vs) {
  const app = vs.app;
  const r = shape(vs);
  if (!r) { app.toast('Face Shaper: select faces first', '', 1600); return false; }
  const rec = { ...r, geom: vs.mesh.geometry };
  vs._shaper = rec;
  vs.selectVerts(r.verts); vs.recordSel?.();
  const undo = () => {
    setGeomState(rec.geom, rec.before); vs.changed(rec.geom);
    if (vs._shaper === rec) vs._shaper = null;
    app.toast('Face Shaper undone', '', 1000);
    return () => { setGeomState(rec.geom, rec.after); vs.changed(rec.geom); app.toast('Face Shaper redone', '', 1000); return undo; };
  };
  rec.entry = { undo };
  app.pushUndo(rec.entry);
  app.toast(`Face Shaper · ${r.faces.length} face${r.faces.length > 1 ? 's' : ''} — change the settings to adjust it · ⌘Z undoes`, '', 2200);
  app.renderSelection?.();
  vs.render();
  return true;
}

let shiftDown = false; // (range sliders' input events carry no keys)
for (const t of ['keydown', 'keyup']) window.addEventListener(t, (e) => { shiftDown = e.shiftKey; }, true);
window.addEventListener('pointerdown', (e) => { shiftDown = e.shiftKey; }, true);

/** Wire Face Shaper's settings: a setting changed right after re-makes the last shaping (the same ⌘Z). */
export function bindShaper(vs, box) {
  const remake = () => {
    const rec = vs._shaper;
    if (!rec || vs.mesh?.geometry !== rec.geom || rec.geom.index !== rec.after.index) return;
    setGeomState(rec.geom, rec.before); vs.changed(rec.geom);
    const r = shape(vs, { faces: rec.faces, before: rec.before });
    if (!r) { setGeomState(rec.geom, rec.after); vs.changed(rec.geom); return; }
    rec.after = r.after; rec.verts = r.verts;
    vs.selectVerts(r.verts);
  };
  for (const b of box.querySelectorAll('[data-fsh]')) b.onclick = () => { setSetting('shaperShape', b.dataset.fsh); remake(); vs.render(); };
  for (const inp of box.querySelectorAll('[data-fs]')) {
    const k = inp.dataset.fs;
    let raf = 0;
    inp.addEventListener('input', () => {
      let val = +inp.value;
      if (shiftDown && k === 'shaperRot') { val = Math.round(val / 15) * 15; inp.value = val; } // Shift: Rotation in 15° steps
      if (shiftDown && k === 'shaperSize') { val = Math.round(val / 0.05) * 0.05; inp.value = val; } // Shift: Size in 5% steps
      setSetting(k, val);
      inp.nextElementSibling.textContent = k === 'shaperSize' ? `${Math.round(val * 100)}%` : k === 'shaperRot' ? `${val}°` : `${val}`;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; vs._quiet = true; try { remake(); } finally { vs._quiet = false; } }); // the canvas follows the drag
    });
  }
}
