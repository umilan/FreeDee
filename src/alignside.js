// Align sides and flip (alignside.js), like Figma, for the selected objects in the 3D view. Alt+W / A / S / D: line the selection up on
// its top / left / bottom / right side — the sides are the gizmo axes nearest to the screen's right and up, as the
// arrow keys move them (Global: the scene's axes, Local: the first layer's). Two or more layers line up with the
// one furthest that way; one layer lines up with the others under the same parent (Figma: with its frame), or else
// stays put. Shift+H / Shift+V: flip the selection horizontally / vertically, in place (mirrored along the screen's
// right / up axis, across the middle of the selection). Each is one ⌘Z.
import * as THREE from 'three';
import { snapTransform as snap, setWorldMatrix as setWorld } from './gizmo.js';

const _v = new THREE.Vector3(), _m = new THREE.Matrix4();

/** The gizmo axis nearest the screen's right (h) or up (!h), and which way along it is screen-positive. */
function screenAxis(gz, h) {
  const cam = gz.app.viewer.camera;
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
  const pick = (dir, skip) => { let best = -1, bd = -1; for (let i = 0; i < 3; i++) { if (i === skip) continue; const d = Math.abs(gz.axis(i).dot(dir)); if (d > bd) { bd = d; best = i; } } return best; };
  const ax = pick(right, -1), ay = pick(up, ax), i = h ? ax : ay;
  const a = gz.axis(i), sign = Math.sign(a.dot(h ? right : up)) || 1;
  return { i, a, sign };
}

/** o's extent along unit world direction a: [min, max] over its meshes' boxes (their corners in the world). */
function extent(o, a) {
  let lo = Infinity, hi = -Infinity;
  o.updateWorldMatrix(true, true);
  o.traverseVisible((m) => {
    if (!m.isMesh || m.userData.lookPart || !m.geometry?.attributes?.position?.count) return;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox;
    for (let k = 0; k < 8; k++) {
      _v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(m.matrixWorld);
      const d = _v.dot(a); if (d < lo) lo = d; if (d > hi) hi = d;
    }
  });
  return lo <= hi ? [lo, hi] : null;
}

/** Alt+W A S D: align the selection to that side (side: 'top' | 'left' | 'bottom' | 'right'). */
export function alignSide(app, side) {
  const gz = app.gizmo;
  if (app.meshEdit || gz.pts) { app.toast('Align works on objects — leave mesh edit first', '', 1400); return; }
  gz.sync();
  const objs = gz.objs.filter((o) => app.models.entryOf(o));
  if (!objs.length) { app.toast('Select objects to align', '', 1200); return; }
  const h = side === 'left' || side === 'right', { a, sign } = screenAxis(gz, h);
  const dir = (side === 'right' || side === 'top' ? 1 : -1) * sign; // +1: the max end along a, −1: the min end
  let ref = objs;
  if (objs.length === 1) { // one: with its siblings (what else is in its group)
    ref = objs[0].parent ? objs[0].parent.children.filter((c) => c !== objs[0] && c.visible && !c.userData.lookPart && app.models.entryOf(c)) : [];
    if (!ref.length) { app.toast('Select two or more objects to align (or one inside a group)', '', 1600); return; }
    ref = [...ref, objs[0]];
  }
  const ex = new Map(ref.map((o) => [o, extent(o, a)]));
  const vals = [...ex.values()].filter(Boolean);
  if (!vals.length) return;
  const target = dir > 0 ? Math.max(...vals.map((e) => e[1])) : Math.min(...vals.map((e) => e[0]));
  const states = [];
  for (const o of objs) {
    const e = ex.get(o) || extent(o, a);
    if (!e) continue;
    const d = target - (dir > 0 ? e[1] : e[0]);
    if (Math.abs(d) < 1e-7) continue;
    const st = { o, before: snap(o) };
    setWorld(o, _m.makeTranslation(a.x * d, a.y * d, a.z * d).multiply(o.matrixWorld));
    st.after = snap(o);
    states.push(st);
  }
  const name = { top: 'top', bottom: 'bottom', left: 'left', right: 'right' }[side];
  if (!states.length) { app.toast(`Already aligned ${name}`, '', 900); return; }
  gz.commit(states, `Align ${name}`);
  gz.sync();
  app.toast(`Aligned ${name} · ⌘Z undoes`, '', 1000);
}

/** Shift+H / Shift+V: flip the selection horizontally (h) or vertically, in place. */
export function flipSel(app, h) {
  const gz = app.gizmo;
  if (app.meshEdit || gz.pts) return false;
  gz.sync();
  const objs = gz.objs.filter((o) => app.models.entryOf(o));
  if (!objs.length) { app.toast('Select objects to flip', '', 1200); return true; }
  const { a } = screenAxis(gz, h);
  // in place, like Figma: across the middle of the selection along that axis
  const ex = objs.map((o) => extent(o, a)).filter(Boolean);
  if (!ex.length) return true;
  const c = (Math.min(...ex.map((e) => e[0])) + Math.max(...ex.map((e) => e[1]))) / 2, P = a.clone().multiplyScalar(c);
  // mirror across the plane through P, across a: M = I − 2 a aᵀ (around P)
  const R = new THREE.Matrix4().set(
    1 - 2 * a.x * a.x, -2 * a.x * a.y, -2 * a.x * a.z, 0,
    -2 * a.y * a.x, 1 - 2 * a.y * a.y, -2 * a.y * a.z, 0,
    -2 * a.z * a.x, -2 * a.z * a.y, 1 - 2 * a.z * a.z, 0,
    0, 0, 0, 1);
  const D = new THREE.Matrix4().makeTranslation(P.x, P.y, P.z).multiply(R).multiply(new THREE.Matrix4().makeTranslation(-P.x, -P.y, -P.z));
  const states = objs.map((o) => ({ o, before: snap(o) }));
  for (const st of states) { setWorld(st.o, _m.multiplyMatrices(D, st.o.matrixWorld)); st.after = snap(st.o); }
  gz.commit(states, h ? 'Flip horizontal' : 'Flip vertical');
  gz.sync();
  app.toast(`Flipped ${h ? 'horizontally' : 'vertically'} · ⌘Z undoes`, '', 1000);
  return true;
}
