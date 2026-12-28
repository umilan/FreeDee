// Even faces preview: while its sliders are open (Actions → Even, mesh edit's Even faces box), the triangles it would
// make show as a wireframe over the meshes and the panel's count says before → after — nothing changes until the
// Even faces button, which then takes the result already worked out (result()). Worked out in the background, a
// pass at a time, and started again when a slider or the meshes change.
import * as THREE from 'three';
import { evenSteps } from './evenfaces.js';
import { settings } from './settings.js';

const SLICE = 25; // ms of work between frames

export class EvenPreview {
  constructor(app) {
    this.app = app;
    this.owner = null;   // 'obj' (Actions row) · 'edit' (mesh edit's box)
    this.meshes = [];
    this.only = null;    // (geom) → per triangle 1 where it may change, or null
    this.results = new Map(); // geom → { key, made }
    this.lines = [];
    this.run = 0;        // the work under way (a newer one stops it)
    this.timer = 0;
  }

  /** The settings and the geometry's state: a result is used only for these. */
  key(g) { return `${settings.evenSize || 1}|${settings.evenFlat ?? 10}|${settings.evenRounds ?? 5}|${g.uuid}|${g.index?.count}|${g.attributes.position.version}|${this.onlyKey || ''}`; }

  /** Show (or keep showing) the preview for owner's meshes; list null: owner's preview closes. */
  sync(owner, list, only = null, onlyKey = '') {
    if (!list?.length) { if (this.owner === owner) this.clear(); return; }
    const same = this.owner === owner && list.length === this.meshes.length && list.every((m, i) => m === this.meshes[i]) && onlyKey === (this.onlyKey || '');
    this.owner = owner; this.meshes = list; this.only = only; this.onlyKey = onlyKey;
    if (same && this.meshes.every((m) => this.results.get(m.geometry)?.key === this.key(m.geometry))) { this.drawCount(); return; }
    this.refresh();
  }

  /** A slider moved: work it out again (a moment after the last change). */
  refresh() {
    clearTimeout(this.timer);
    if (!this.owner) return;
    this.timer = setTimeout(() => this.work(), 120);
    this.drawCount('Previewing…');
  }

  /** The preview's result for geometry g with the current settings (Even faces uses it), or undefined. */
  result(g) { const r = this.results.get(g); return r && r.key === this.key(g) ? r : undefined; }

  /** Close: lines gone, work stopped. */
  clear() {
    clearTimeout(this.timer); this.run++;
    this.owner = null; this.meshes = []; this.only = null; this.onlyKey = '';
    this.results.clear(); this.removeLines();
  }

  removeLines() {
    for (const l of this.lines) { l.removeFromParent(); if (!l.userData.sharedGeom) l.geometry.dispose(); l.material.dispose(); }
    this.lines = [];
    this.app.viewer.requestRender?.();
  }

  /** Work out every mesh's result, a slice at a time, then draw. */
  async work() {
    const run = ++this.run, geoms = [...new Set(this.meshes.map((m) => m.geometry))];
    let t0 = performance.now();
    for (const [i, g] of geoms.entries()) {
      const k = this.key(g);
      if (this.results.get(g)?.key === k) continue;
      const gen = evenSteps(g, settings.evenSize || 1, this.only ? this.only(g) : null, { flat: settings.evenFlat ?? 10, rounds: settings.evenRounds ?? 5 });
      let made;
      for (;;) {
        const { value, done } = gen.next();
        if (run !== this.run) return; // (a newer one started)
        if (done) { made = value; break; }
        if (performance.now() - t0 > SLICE) {
          this.drawCount(`Previewing… ${Math.round(((i + (value[1] || 0)) / geoms.length) * 100)}%`);
          await new Promise((r) => setTimeout(r, 0));
          if (run !== this.run) return;
          t0 = performance.now();
        }
      }
      this.results.set(g, { key: k, made });
    }
    this.draw();
  }

  /** The wireframes of the results, over their meshes (lifted a hair off the surface so they show). */
  draw() {
    this.removeLines();
    const helpers = this.app.viewer.helpers || this.app.viewer.scene;
    for (const m of this.meshes) {
      const made = this.result(m.geometry)?.made;
      if (!made) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', made.attributes.position); g.setIndex(made.index);
      g.computeBoundingBox(); g.computeVertexNormals();
      const lift = g.boundingBox.getSize(new THREE.Vector3()).length() * 0.0015;
      const P = g.attributes.position, N = g.attributes.normal, lifted = new Float32Array(P.count * 3);
      for (let i = 0; i < P.count; i++) { lifted[3 * i] = P.getX(i) + N.getX(i) * lift; lifted[3 * i + 1] = P.getY(i) + N.getY(i) * lift; lifted[3 * i + 2] = P.getZ(i) + N.getZ(i) * lift; }
      const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(lifted, 3)); lg.setIndex(made.index);
      const wire = new THREE.WireframeGeometry(lg); lg.dispose();
      // the new surface, drawn into depth only (no colour) before the lines: lines on the far side stay hidden behind
      // it — in mesh edit the mesh itself is see-through, so without it the back's lines showed through as well
      const occ = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.FrontSide }));
      occ.matrixAutoUpdate = false; occ.matrix.copy(m.matrixWorld); occ.matrixWorldAutoUpdate = false; occ.matrixWorld.copy(m.matrixWorld);
      occ.renderOrder = 2; occ.raycast = () => {}; occ.userData.lookPart = true; occ.userData.sharedGeom = false; occ.name = 'Even faces preview (depth)';
      m.updateWorldMatrix(true, false); occ.matrix.copy(m.matrixWorld); occ.matrixWorld.copy(m.matrixWorld);
      if (this.app.meshEdit === m) { helpers.add(occ); this.lines.push(occ); } else { occ.material.dispose(); g.dispose(); } // (mesh edit only: in object mode the mesh is solid and hides them itself)
      const l = new THREE.LineSegments(wire, new THREE.LineBasicMaterial({ color: 0x4da3ff, transparent: true, opacity: 0.9 }));
      m.updateWorldMatrix(true, false);
      l.matrixAutoUpdate = false; l.matrix.copy(m.matrixWorld); l.matrixWorldAutoUpdate = false; l.matrixWorld.copy(m.matrixWorld);
      l.renderOrder = 3; l.raycast = () => {}; l.userData.lookPart = true; l.name = 'Even faces preview';
      helpers.add(l); this.lines.push(l);
    }
    this.drawCount();
    this.app.viewer.requestRender?.();
  }

  /** The panel's count: before → after triangles (or text, while it works). */
  drawCount(text = null) {
    if (text == null) {
      let a = 0, b = 0, done = true;
      for (const g of new Set(this.meshes.map((m) => m.geometry))) {
        const now = (g.index ? g.index.count : g.attributes.position.count) / 3;
        const r = this.result(g);
        if (!r) { done = false; break; }
        a += now; b += r.made ? r.made.after : now;
      }
      text = done ? (a === b ? `${a.toLocaleString()} triangles — already even at this size` : `${a.toLocaleString()} → ${b.toLocaleString()} triangles (blue: the new faces)`) : 'Previewing…';
    }
    for (const el of document.querySelectorAll('[data-even-est]')) el.textContent = text;
  }
}
