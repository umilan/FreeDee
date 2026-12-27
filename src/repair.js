// Repair mesh (mesh edit → Selection menu, or object Actions → Repair): find what is broken in a mesh and fix it in
// one go (one ⌘Z). Inspect first: near-duplicate points (they keep faces from joining up), broken triangles
// (zero-area or doubled), flipped faces (the dark patches of scans: their inside shows), holes, small loose pieces
// and non-manifold edges (shown, left as they are). Repair then, in order: merges the near-duplicate points,
// removes the broken triangles, turns every face the way of its neighbours and the whole outward (a closed piece:
// by its volume; an open one: the way most of its faces already point), removes the small loose pieces (off by
// default), fills the holes (holes.js — curved, as dense as the mesh around, the texture beside them repainted
// over them; the border of an open sheet or scan is no hole and stays open) and rebuilds the shading of the points it touched.
import * as THREE from 'three';
import { settings, setSetting } from './settings.js';
import { geomState, setGeomState } from './geomstate.js';
import { findHoles, fillHoles } from './holes.js';
import { runBusy, drive, runSync } from './busy.js';

const BORDER = 0.1; // an open loop enclosing more than this share of the surface is a border, not a hole

/** Inspect the (indexed) geometry: what is broken, per point and face. */
export function analyze(geom) { return runSync(analyzeSteps(geom)); }

const BIG = 0x3fff; // a progress step every this many points / faces
/** analyze() cut in pieces: yields [text, share done] now and then (busy.js drives it with the progress card). */
function* analyzeSteps(geom) {
  const Pa = geom.attributes.position, n = Pa.count, I = geom.index.array, m = Math.floor(geom.index.count / 3);
  geom.computeBoundingBox();
  const diag = geom.boundingBox.getSize(new THREE.Vector3()).length() || 1, tol = Math.max(diag * 1e-5, 1e-9);
  // exact points, then near ones merged (within tol)
  const P = new Float64Array(n * 3);
  for (let v = 0; v < n; v++) { P[3 * v] = Pa.getX(v); P[3 * v + 1] = Pa.getY(v); P[3 * v + 2] = Pa.getZ(v); }
  const exact = new Map(), eid = new Int32Array(n), erep = [];
  for (let v = 0; v < n; v++) {
    if (!(v & BIG)) yield ['Checking points…', 0.15 * v / n];
    const k = `${P[3 * v]},${P[3 * v + 1]},${P[3 * v + 2]}`;
    let e = exact.get(k);
    if (e === undefined) { e = erep.length; exact.set(k, e); erep.push(v); }
    eid[v] = e;
  }
  const grid = new Map(), cell = tol * 2, crep = [], ecid = new Int32Array(erep.length);
  const ck = (x, y, z) => `${x},${y},${z}`;
  for (let e = 0; e < erep.length; e++) {
    if (!(e & BIG)) yield ['Looking for near-duplicate points…', 0.15 + 0.2 * e / erep.length];
    const v = erep[e], x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const l = grid.get(ck(cx + dx, cy + dy, cz + dz));
      if (l) for (const c of l) { const r = crep[c]; if (Math.hypot(P[3 * r] - x, P[3 * r + 1] - y, P[3 * r + 2] - z) <= tol) { found = c; break; } }
    }
    if (found < 0) {
      found = crep.length; crep.push(v);
      const key = ck(cx, cy, cz); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(found);
    }
    ecid[e] = found;
  }
  const ng = crep.length, gid = new Int32Array(n);
  for (let v = 0; v < n; v++) gid[v] = ecid[eid[v]];
  const near = erep.length - ng, multi = new Uint8Array(ng), cnt = new Int32Array(ng); // multi: a place with points not joined
  for (let e = 0; e < erep.length; e++) if (++cnt[ecid[e]] > 1) multi[ecid[e]] = 1;
  // broken triangles: zero-area (or two corners one point) and doubled ones
  const bad = new Uint8Array(m), seen = new Set();
  let degenerate = 0, doubled = 0;
  const gp = (g, k) => P[3 * crep[g] + k];
  for (let f = 0; f < m; f++) {
    if (!(f & BIG)) yield ['Checking triangles…', 0.35 + 0.15 * f / m];
    const a = gid[I[3 * f]], b = gid[I[3 * f + 1]], c = gid[I[3 * f + 2]];
    if (a === b || b === c || a === c) { bad[f] = 1; degenerate++; continue; }
    const ux = gp(b, 0) - gp(a, 0), uy = gp(b, 1) - gp(a, 1), uz = gp(b, 2) - gp(a, 2), wx = gp(c, 0) - gp(a, 0), wy = gp(c, 1) - gp(a, 1), wz = gp(c, 2) - gp(a, 2);
    if (Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) < tol * tol) { bad[f] = 1; degenerate++; continue; }
    const s = [a, b, c].sort((p, q) => p - q), k = `${s[0]},${s[1]},${s[2]}`;
    if (seen.has(k)) { bad[f] = 2; doubled++; continue; }
    seen.add(k);
  }
  // edges (by merged points): the faces on each and which way each runs along it
  const emap = new Map(), ef = new Int32Array(m * 6).fill(-1), ecnt = new Int32Array(m * 3), fe = new Int32Array(m * 3).fill(-1), fdir = new Int8Array(m * 3);
  let ne = 0;
  for (let f = 0; f < m; f++) {
    if (!(f & BIG)) yield ['Joining edges…', 0.5 + 0.15 * f / m];
    if (bad[f]) continue;
    for (let k = 0; k < 3; k++) {
      const a = gid[I[3 * f + k]], b = gid[I[3 * f + (k + 1) % 3]], lo = Math.min(a, b), hi = Math.max(a, b), key = lo * ng + hi;
      let e = emap.get(key);
      if (e === undefined) { e = ne++; emap.set(key, e); }
      if (ecnt[e] < 2) ef[2 * e + ecnt[e]] = f;
      ecnt[e]++;
      fe[3 * f + k] = e; fdir[3 * f + k] = a < b ? 1 : -1;
    }
  }
  let nonManifold = 0;
  for (let e = 0; e < ne; e++) if (ecnt[e] > 2) nonManifold++;
  // pieces, and each face turned the way of its neighbours (s: +1 as it is, -1 flipped)
  const s = new Int8Array(m), comp = new Int32Array(m).fill(-1), sizes = [], q = new Int32Array(m);
  for (let f0 = 0; f0 < m; f0++) {
    if (!(f0 & BIG)) yield ['Finding flipped faces and pieces…', 0.65 + 0.2 * f0 / m];
    if (bad[f0] || comp[f0] >= 0) continue;
    const c = sizes.length;
    let h = 0, t = 0, open = 0;
    q[t++] = f0; comp[f0] = c; s[f0] = 1;
    const faces = [];
    while (h < t) {
      const f = q[h++]; faces.push(f);
      for (let k = 0; k < 3; k++) {
        const e = fe[3 * f + k];
        if (ecnt[e] === 1) open++;
        if (ecnt[e] !== 2) continue;
        const g = ef[2 * e] === f ? ef[2 * e + 1] : ef[2 * e];
        if (comp[g] >= 0) continue;
        let kg = 0; while (fe[3 * g + kg] !== e) kg++;
        s[g] = -s[f] * fdir[3 * f + k] * fdir[3 * g + kg]; // runs along the shared edge the other way than f
        comp[g] = c; q[t++] = g;
      }
    }
    // the whole piece outward: by its volume when closed, else the way most of its faces point
    let invert;
    if (!open) {
      let vol = 0;
      for (const f of faces) {
        const a = crep[gid[I[3 * f]]], b = crep[gid[I[3 * f + 1]]], cc = crep[gid[I[3 * f + 2]]];
        const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2], bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2], cx = P[3 * cc], cy = P[3 * cc + 1], cz = P[3 * cc + 2];
        vol += s[f] * (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx));
      }
      invert = vol < 0;
    } else {
      let neg = 0;
      for (const f of faces) if (s[f] < 0) neg++;
      invert = neg * 2 > faces.length;
    }
    if (invert) for (const f of faces) s[f] = -s[f];
    sizes.push(faces.length);
  }
  let flipped = 0;
  for (let f = 0; f < m; f++) if (s[f] < 0) flipped++;
  // small loose pieces: under 1% of the faces (never the biggest)
  const kept = m - degenerate - doubled, big = sizes.indexOf(Math.max(0, ...sizes));
  const small = sizes.map((z, i) => i !== big && z < Math.max(1, kept * 0.01));
  let loose = 0, looseFaces = 0;
  small.forEach((x, i) => { if (x) { loose++; looseFaces += sizes[i]; } });
  // holes: loops of open edges (each runs the way of its face), a border when it encloses much of the surface
  yield ['Finding holes…', 0.85];
  let area = 0;
  for (let f = 0; f < m; f++) if (!bad[f]) area += triArea(P, crep, gid[I[3 * f]], gid[I[3 * f + 1]], gid[I[3 * f + 2]]);
  const next = new Map();
  for (let f = 0; f < m; f++) {
    if (bad[f]) continue;
    for (let k = 0; k < 3; k++) {
      if (ecnt[fe[3 * f + k]] !== 1) continue;
      let a = gid[I[3 * f + k]], b = gid[I[3 * f + (k + 1) % 3]];
      if (s[f] < 0) [a, b] = [b, a];
      if (!next.has(a)) next.set(a, []);
      next.get(a).push(b);
    }
  }
  const rims = [];
  let holes = 0, borders = 0;
  yield ['Finding holes…', 0.93];
  for (const start of next.keys()) {
    while (next.get(start).length) {
      const loop = [start];
      let cur = start;
      for (let guard = 0; guard < 1e6; guard++) {
        const l = next.get(cur); if (!l || !l.length) break;
        cur = l.pop(); if (cur === start) break;
        loop.push(cur);
      }
      if (loop.length < 3) continue;
      const pts = loop.map((g) => new THREE.Vector3(P[3 * crep[g]], P[3 * crep[g] + 1], P[3 * crep[g] + 2]));
      if (isBorder(pts, area)) borders++; else { holes++; rims.push(...loop); }
    }
  }
  return { n, m, ng, tol, gid, crep, near, multi, bad, degenerate, doubled, nonManifold, s, comp, flipped, sizes, small, loose, looseFaces, holes, borders, rims, area, pieces: sizes.length };
}

function triArea(P, crep, a, b, c) {
  a = crep[a]; b = crep[b]; c = crep[c];
  const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2], wx = P[3 * c] - P[3 * a], wy = P[3 * c + 1] - P[3 * a + 1], wz = P[3 * c + 2] - P[3 * a + 2];
  return Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
}

/** An open loop that encloses much of the surface (or is very long) is the border of a sheet or scan. */
function isBorder(pts, area) {
  if (pts.length > 5000) return true;
  const n = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n.length() / 2 > area * BORDER;
}

/** Open the Repair panel: inspect the edited mesh. */
export async function openRepair(vs) {
  const d = vs.data();
  if (!d) return;
  const report = await runBusy(vs.app, (tick) => drive(analyzeSteps(d.geom), tick));
  if (!report || vs.mesh?.geometry !== d.geom) return;
  vs._repair = { geom: d.geom, report, result: null, entry: null };
  vs.render();
}

/** The report again after ⌘Z / redo (with the progress card on a big mesh). */
async function reinspect(vs, geom) {
  const report = await runBusy(vs.app, (tick) => drive(analyzeSteps(geom), tick, 0, 1));
  if (report && vs._repair?.geom === geom && vs.mesh?.geometry === geom) { vs._repair.report = report; vs.render(); }
}

/** The panel's body (empty when the panel is closed or something else happened since). */
export function repairHtml(vs) {
  const rec = vs._repair, st = vs.app.undoStack || [];
  if (!rec || vs.mesh?.geometry !== rec.geom || (rec.entry && st[st.length - 1] !== rec.entry)) return '';
  const r = rec.report, s = settings, fmt = (x) => x.toLocaleString('en-US');
  const row = (key, count, label, title) => `<label class="simp-merge rp-row${count ? '' : ' rp-ok'}" title="${title}"><input type="checkbox" data-rp="${key}"${s[key] ? ' checked' : ''}${count ? '' : ' disabled'}><span>${label}</span><b>${fmt(count)}</b></label>`;
  const fixable = (s.repairWeld && r.near) || (s.repairClean && r.degenerate + r.doubled) || (s.repairFlip && r.flipped) || (s.repairHoles && r.holes) || (s.repairLoose && r.loose);
  return `${rec.result ? `<div class="paint-row rp-done">${rec.result}</div>` : ''}
    <div class="rp-list">
      ${row('repairWeld', r.near, 'Merge near-duplicate points', 'Points at (almost) the same place that are not joined: the faces around them do not connect — merged into one')}
      ${row('repairClean', r.degenerate + r.doubled, 'Remove broken triangles', `Triangles with no area (${fmt(r.degenerate)}) and triangles twice on the same points (${fmt(r.doubled)}) — removed`)}
      ${row('repairFlip', r.flipped, 'Turn flipped faces outward', 'Faces turned the other way than their neighbours (their dark inside shows) — turned to match, and each piece outward')}
      ${row('repairHoles', r.holes, 'Fill holes', `Holes in the surface — filled with triangles as dense as the mesh around and curved like it${r.borders ? ` · ${fmt(r.borders)} open border${r.borders > 1 ? 's' : ''} (the edge of an open sheet or scan) stay open` : ''}`)}
      ${r.holes && vs.mesh?.geometry?.attributes?.uv ? `<label class="simp-merge rp-row rp-sub" title="Paint the filled holes with the texture of the surface beside them (healed into the rim) — off: the fill takes the colours of its rim stretched"><input type="checkbox" data-rp="repairTex"${s.repairTex ? ' checked' : ''}${s.repairHoles ? '' : ' disabled'}><span>Repaint texture over them</span><b></b></label>` : ''}
      ${row('repairLoose', r.loose, 'Remove small loose pieces', `Pieces not joined to the rest, under 1% of the faces each (${fmt(r.looseFaces)} faces in all) — off: kept`)}
    </div>
    <div class="paint-row muted rp-info">${fmt(r.m)} triangles · ${fmt(r.pieces)} piece${r.pieces === 1 ? '' : 's'}${r.borders ? ` · ${fmt(r.borders)} open border${r.borders > 1 ? 's' : ''}` : ''}${r.nonManifold ? ` · ${fmt(r.nonManifold)} edge${r.nonManifold > 1 ? 's' : ''} with 3+ faces (left as they are)` : ''}</div>
    <div class="paint-row rp-btns">
      <button class="btn small" data-rpa="select" title="Select the points of what is broken (in the checked rows), to see where it is"${problemVerts(vs, r).length ? '' : ' disabled'}>Select problems</button>
      <button class="btn small primary" data-rpa="fix" title="Fix the checked rows — one ⌘Z undoes it all"${fixable ? '' : ' disabled'}>${fixable ? 'Repair' : 'Nothing to repair'}</button>
    </div>`;
}

/** The panel's buttons and checkboxes. */
export function bindRepair(vs, box) {
  for (const c of box.querySelectorAll('[data-rp]')) c.onchange = () => { setSetting(c.dataset.rp, c.checked); vs.render(); };
  const sel = box.querySelector('[data-rpa="select"]');
  if (sel) sel.onclick = () => { const v = problemVerts(vs, vs._repair.report); vs.selectVerts(v); vs.recordSel?.(); vs.render(); vs.app.renderSelection?.(); };
  const fix = box.querySelector('[data-rpa="fix"]');
  if (fix) fix.onclick = () => runRepair(vs);
}

/** The points of the broken parts (by the checked rows; all when none is checked). */
function problemVerts(vs, r) {
  const s = settings, any = s.repairWeld || s.repairClean || s.repairFlip || s.repairHoles || s.repairLoose;
  const want = (k) => !any || s[k];
  const geom = vs._repair?.geom, I = geom?.index?.array;
  if (!I) return [];
  const g = new Uint8Array(r.ng), out = [];
  if (want('repairWeld')) g.set(r.multi);
  for (let f = 0; f < r.m; f++) {
    const hit = (want('repairClean') && r.bad[f]) || (want('repairFlip') && r.s[f] < 0) || (want('repairLoose') && r.comp[f] >= 0 && r.small[r.comp[f]]);
    if (hit) for (let k = 0; k < 3; k++) g[r.gid[I[3 * f + k]]] = 1;
  }
  if (want('repairHoles')) for (const x of r.rims) g[x] = 1;
  for (let v = 0; v < r.n; v++) if (g[r.gid[v]]) out.push(v);
  return out;
}

/** Fix the checked rows (see the top). One ⌘Z. The progress card shows while it works on a big mesh. */
export function runRepair(vs) {
  return runBusy(vs.app, (tick) => repairWork(vs, tick));
}

async function repairWork(vs, tick) {
  const undo = { revert: null }; // what Cancel puts back (the mesh as it was, the repainted texture)
  try { return await repairSteps(vs, tick, undo); } catch (e) { if (e.name === 'Cancelled') undo.revert?.(); throw e; }
}

/** Repair's steps (Cancel can stop it until tick.commit()). */
async function repairSteps(vs, tick, cancel) {
  const app = vs.app, d = vs.data();
  if (!d) return;
  const geom = d.geom, s = settings, r = await drive(analyzeSteps(geom), tick, 0, 0.4);
  await tick('Rebuilding the mesh…', 0.45);
  const before = geomState(geom);
  cancel.revert = () => { setGeomState(geom, before); vs.changed(geom); vs.render?.(); };
  const n = r.n, m = r.m, I = geom.index.array;
  const weld = s.repairWeld && r.near > 0, clean = s.repairClean, flip = s.repairFlip, loose = s.repairLoose;
  // which faces stay, which turn
  const keep = new Uint8Array(m), turn = new Uint8Array(m);
  let removed = 0, turned = 0;
  for (let f = 0; f < m; f++) {
    const drop = (clean && r.bad[f]) || (loose && r.comp[f] >= 0 && r.small[r.comp[f]]);
    if (drop) { removed++; continue; }
    keep[f] = 1;
    if (flip && r.s[f] < 0) { turn[f] = 1; turned++; }
  }
  // attributes: new arrays (the old ones stay for ⌘Z)
  const attrs = { ...geom.attributes }, touched = new Uint8Array(n);
  if (weld || turned) {
    for (const name of ['position', 'normal']) {
      const a = geom.attributes[name];
      if (!a) continue;
      const arr = new Float32Array(n * 3);
      for (let v = 0; v < n; v++) { arr[3 * v] = a.getX(v); arr[3 * v + 1] = a.getY(v); arr[3 * v + 2] = a.getZ(v); }
      attrs[name] = new THREE.BufferAttribute(arr, 3);
    }
  }
  if (weld) {
    const pos = attrs.position, src = geom.attributes.position;
    for (let v = 0; v < n; v++) {
      const rep = r.crep[r.gid[v]];
      if (rep !== v && (src.getX(rep) !== src.getX(v) || src.getY(rep) !== src.getY(v) || src.getZ(rep) !== src.getZ(v))) {
        pos.setXYZ(v, src.getX(rep), src.getY(rep), src.getZ(rep)); touched[v] = 1; touched[rep] = 1;
      }
    }
  }
  // the index, group by group
  const Ctor = n > 65535 ? Uint32Array : Uint16Array, idx = new Ctor((m - removed) * 3), groups = [];
  let w = 0;
  const spans = geom.groups.length ? geom.groups : [{ start: 0, count: m * 3, materialIndex: 0 }];
  for (const gr of spans) {
    const start = w;
    for (let f = Math.floor(gr.start / 3); f < Math.min(m, Math.floor((gr.start + gr.count) / 3)); f++) {
      if (!keep[f]) continue;
      const a = I[3 * f], b = I[3 * f + 1], c = I[3 * f + 2];
      if (turn[f]) { idx[w++] = a; idx[w++] = c; idx[w++] = b; touched[a] = touched[b] = touched[c] = 1; } else { idx[w++] = a; idx[w++] = b; idx[w++] = c; }
    }
    if (geom.groups.length) groups.push({ start, count: w - start, materialIndex: gr.materialIndex });
  }
  // quads and larger faces: dropped with their triangles, turned with them
  const polys = (list) => {
    if (!list) return undefined;
    const dir = new Map();
    for (let f = 0; f < m; f++) for (let k = 0; k < 3; k++) dir.set(I[3 * f + k] * n + I[3 * f + (k + 1) % 3], f);
    const out = [];
    for (const p of list) {
      const f = dir.get(p[0] * n + p[1]);
      if (f === undefined || !keep[f]) continue;
      out.push(turn[f] ? [p[0], ...p.slice(1).reverse()] : p);
    }
    return out;
  };
  const quadList = [], q0 = geom.userData.quads || [];
  for (let i = 0; i + 3 < q0.length; i += 4) quadList.push([q0[i], q0[i + 1], q0[i + 2], q0[i + 3]]);
  const ngList = [], n0 = geom.userData.ngons || [];
  for (let i = 0; i < n0.length; i += n0[i] + 1) ngList.push(n0.slice(i + 1, i + 1 + n0[i]));
  const qs = removed || turned ? polys(quadList) : quadList, ns = removed || turned ? polys(ngList) : ngList;
  const mid = {
    attrs, index: new THREE.BufferAttribute(idx, 1), groups,
    quads: qs.length ? qs.flat() : undefined, ngons: ns.length ? ns.flatMap((p) => [p.length, ...p]) : undefined,
  };
  // shading of the touched points, from their faces as they are now
  if (attrs.normal && (weld || turned)) {
    const pos = attrs.position, nrm = attrs.normal, acc = new Float32Array(n * 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < w; i += 3) {
      const ia = idx[i], ib = idx[i + 1], ic = idx[i + 2];
      if (!touched[ia] && !touched[ib] && !touched[ic]) continue;
      a.fromBufferAttribute(pos, ia); b.fromBufferAttribute(pos, ib); c.fromBufferAttribute(pos, ic);
      b.sub(a); c.sub(a); b.cross(c); // area-weighted
      for (const v of [ia, ib, ic]) { acc[3 * v] += b.x; acc[3 * v + 1] += b.y; acc[3 * v + 2] += b.z; }
    }
    // a point's copies (texture seams) share the shading of the place
    const sum = new Map();
    for (let v = 0; v < n; v++) if (touched[v]) { const k = r.gid[v], t = sum.get(k) || [0, 0, 0]; t[0] += acc[3 * v]; t[1] += acc[3 * v + 1]; t[2] += acc[3 * v + 2]; sum.set(k, t); }
    const old = geom.attributes.normal;
    for (let v = 0; v < n; v++) {
      if (!touched[v]) continue;
      const t = sum.get(r.gid[v]), l = Math.hypot(t[0], t[1], t[2]);
      if (!l) continue;
      // a hard edge (the copy's old shading far from the place's): keep it hard, only turned the right way
      const ox = old.getX(v), oy = old.getY(v), oz = old.getZ(v), own = Math.hypot(acc[3 * v], acc[3 * v + 1], acc[3 * v + 2]);
      if (own && (ox * t[0] + oy * t[1] + oz * t[2]) / l < 0.5 && Math.abs(ox * acc[3 * v] + oy * acc[3 * v + 1] + oz * acc[3 * v + 2]) / own > 0.5) {
        const sg = Math.sign(ox * acc[3 * v] + oy * acc[3 * v + 1] + oz * acc[3 * v + 2]) || 1;
        nrm.setXYZ(v, ox * sg, oy * sg, oz * sg);
      } else nrm.setXYZ(v, t[0] / l, t[1] / l, t[2] / l);
    }
  }
  const changed = weld || removed || turned;
  if (changed) { await tick('Updating the mesh…', 0.55); setGeomState(geom, mid); vs.changed(geom); }
  // holes (on the repaired surface), filled by holes.js — its own ⌘Z is folded into this one
  let filled = 0, texUndo = null, textured = false;
  if (s.repairHoles && r.holes) {
    await tick(`Filling ${r.holes.toLocaleString('en-US')} hole${r.holes > 1 ? 's' : ''}${s.repairTex ? ' and repainting them' : ''}…`, 0.6);
    const dd = vs.data(), all = new Uint8Array(dd.ng).fill(1);
    let area = 0;
    { const P = geom.attributes.position, J = geom.index.array, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      for (let i = 0; i + 2 < geom.index.count; i += 3) { a.fromBufferAttribute(P, J[i]); b.fromBufferAttribute(P, J[i + 1]); c.fromBufferAttribute(P, J[i + 2]); area += b.sub(a).cross(c.sub(a)).length() / 2; } }
    const loops = findHoles(dd, geom, all, new Uint8Array(0)).filter((l) => !isBorder(l.map((g) => new THREE.Vector3(dd.gp[3 * g], dd.gp[3 * g + 1], dd.gp[3 * g + 2])), area));
    if (loops.length) {
      if (!changed) setGeomState(geom, { ...before, attrs: { ...before.attrs }, index: new THREE.BufferAttribute(geom.index.array.slice(), 1) }); // (holes.js writes into the index: keep the old one for ⌘Z)
      const push = app.pushUndo, tex = settings.vselTex;
      app.pushUndo = () => {}; settings.vselTex = !!s.repairTex; // (one ⌘Z: the fill's texture undo is folded in below)
      try { const f = fillHoles(vs, loops, null); filled = f?.holes || 0; texUndo = f?.undoTex || null; textured = !!f?.textured; const back = cancel.revert; cancel.revert = () => { texUndo?.(); back(); }; } catch (e) { console.warn('repair: fill holes', e); } finally { app.pushUndo = push; settings.vselTex = tex; }
    }
  }
  if (!changed && !filled) { app.toast('Nothing to repair with the rows checked', '', 1800); return; }
  await tick('Updating the mesh…', 0.75);
  tick.commit?.(); // (from here it finishes: Cancel is gone)
  const fin = geomState(geom);
  fin.index = new THREE.BufferAttribute(geom.index.array.slice(0, geom.index.count), 1);
  setGeomState(geom, fin); vs.changed(geom);
  const parts = [];
  if (weld) parts.push(`${r.near.toLocaleString('en-US')} points merged`);
  if (removed) parts.push(`${removed.toLocaleString('en-US')} triangles removed`);
  if (turned) parts.push(`${turned.toLocaleString('en-US')} faces turned`);
  if (filled) parts.push(`${filled} hole${filled > 1 ? 's' : ''} filled${textured ? ' and repainted' : ''}`);
  const label = `Repair: ${parts.join(' · ')}`;
  const swap = (st) => { setGeomState(geom, st); vs.changed(geom); if (vs.mesh?.geometry === geom) { vs.selectVerts([]); if (vs._repair?.geom === geom) reinspect(vs, geom); vs.render(); } };
  vs.selectVerts([]);
  // the repainted texture (the fill's own material) goes back and forth with the shape
  const undo = () => {
    const texRedo = texUndo ? texUndo() : null;
    swap(before); app.toast('Repair undone', '', 1000);
    return () => { swap(fin); if (texRedo) texUndo = texRedo(); app.toast('Repair redone', '', 1000); return undo; };
  };
  const entry = { undo };
  app.pushUndo(entry);
  const report = await drive(analyzeSteps(geom), (t, f) => tick(t && `Checking the result: ${t[0].toLowerCase()}${t.slice(1)}`, f), 0.8, 1);
  vs._repair = { geom, report, result: `Done — ${parts.join(' · ')}`, entry };
  vs.render(); app.renderSelection?.();
  app.toast(`${label} · ⌘Z undoes`, '', 2600);
}
