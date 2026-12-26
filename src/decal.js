// Decals: an image plate (an image opened on its own) turned into a decal — its picture is projected straight
// through the plate onto every surface within reach in front of it and behind it (Depth: a share of the plate's
// size), lies on them as a sticker (their shading, the image's transparency) and follows the plate live: move,
// turn or size the plate with the gizmo and the decal slides over the surfaces. The plate is its projector: it shows
// see-through while selected (to grab it), else it is hidden but still takes clicks (a click on the decal picks
// it). Object panel → Decal (an image plate selected): the switch and Depth (Shift: 5% steps); each one ⌘Z, kept
// with the session ({ decal } step). Surfaces turned away from the plate get the picture the right way round too.
// On: All layers, or Only these — picked in the view (Pick in view: each click adds or takes off a layer; Esc ends),
// shown as chips (rec.only: their keys, model:path). Bake to paint layer: the decal becomes paint — drawn into the
// paint layer of every surface it lies on (paintlayer.js, as the Paint brush paints), the decal is turned off and its
// plate hidden; one ⌘Z brings it all back.
import * as THREE from 'three';
import { icon } from './icons.js';
import { ensureLayer } from './paintlayer.js';

const PLATES = new Set();          // plates that are (or were) decals
const REAL = new WeakMap();        // plate → its own material while it stands in
const STAND = new WeakMap();       // own material → { hidden, ghost }
let shiftDown = false;
addEventListener('keydown', (e) => { if (e.key === 'Shift') shiftDown = true; }, true);
addEventListener('keyup', (e) => { if (e.key === 'Shift') shiftDown = false; }, true);
addEventListener('blur', () => { shiftDown = false; });

const within = (o, root) => { for (let x = o; x; x = x.parent) if (x === root) return true; return false; };
const isShown = (o, scene) => { for (let x = o; x; x = x.parent) { if (!x.visible) return false; if (x === scene) return true; } return false; };

/** Make the plate a decal (rec: its session step { decal, depth, on }). */
export function registerDecal(plate, rec) { plate.userData.decal = rec; PLATES.add(plate); }

function standIn(m, mode) {
  let s = STAND.get(m);
  if (!s) {
    const mk = (f) => { const d = m.clone(); d.userData = { ...m.userData, editDim: true, dimOf: m, decalStand: true }; f(d); return d; };
    s = { hidden: mk((d) => { d.visible = false; }), ghost: mk((d) => { d.transparent = true; d.depthWrite = false; d.opacity = 0.25; }) };
    STAND.set(m, s);
  }
  return s[mode];
}

/** The projector of a plate: origin, its axes in the world (ex, ey: the plate's x / y, ez: its facing, unit), its rectangle and depth. */
function projector(plate, depth) {
  plate.updateWorldMatrix(true, false);
  const g = plate.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  const b = g.boundingBox, M = plate.matrixWorld;
  const o = new THREE.Vector3().setFromMatrixPosition(M);
  const ex = new THREE.Vector3().setFromMatrixColumn(M, 0), ey = new THREE.Vector3().setFromMatrixColumn(M, 1);
  const ez = ex.clone().cross(ey).normalize();
  const W = (b.max.x - b.min.x) * ex.length(), H = (b.max.y - b.min.y) * ey.length();
  return { o, ex, ey, ez, lx: ex.lengthSq() || 1, ly: ey.lengthSq() || 1, x0: b.min.x, x1: b.max.x, y0: b.min.y, y1: b.max.y, D: Math.max(W, H) * depth, size: Math.max(W, H) };
}

/** The decal's geometry (world coordinates) for a plate over the given meshes, or null. */
export function decalGeometry(plate, depth, meshes, reach = null) {
  const pj = projector(plate, depth), { o, ex, ey, ez, lx, ly, x0, x1, y0, y1, D } = pj;
  if (!(x1 > x0 && y1 > y0 && D > 0)) return null;
  // the projector box in the world (to skip meshes far away)
  const box = new THREE.Box3();
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [-D, D]) box.expandByPoint(o.clone().addScaledVector(ex, x).addScaledVector(ey, y).addScaledVector(ez, z));
  const pos = [], nrm = [], uv = [], eps = pj.size * 2e-4, reached = [];
  const wb = new THREE.Box3(), nm = new THREE.Matrix3(), v = new THREE.Vector3(), n = new THREE.Vector3();
  const planes = [[0, 1, x0], [0, -1, x1], [1, 1, y0], [1, -1, y1], [2, 1, -D], [2, -1, D]]; // keep: s·coord ≥ s·bound
  for (const mesh of meshes) {
    const g = mesh.geometry, P = g.attributes.position, N = g.attributes.normal;
    if (!P) continue;
    if (!g.boundingBox) g.computeBoundingBox();
    wb.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
    if (!wb.intersectsBox(box)) continue;
    const M = mesh.matrixWorld;
    nm.getNormalMatrix(M);
    // every point in the projector's coordinates (x, y: the plate's own; z: the distance in front of it)
    const cnt = P.count, Q = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(M).sub(o);
      Q[3 * i] = v.dot(ex) / lx; Q[3 * i + 1] = v.dot(ey) / ly; Q[3 * i + 2] = v.dot(ez);
    }
    const I = g.index, nt = I ? Math.floor(I.count / 3) : Math.floor(cnt / 3), had = pos.length;
    for (let t = 0; t < nt; t++) {
      const a = I ? I.getX(3 * t) : 3 * t, b = I ? I.getX(3 * t + 1) : 3 * t + 1, c = I ? I.getX(3 * t + 2) : 3 * t + 2;
      // all three corners outside one side of the box: skip
      let out = false;
      for (const [k, s, lim] of planes) if (s * Q[3 * a + k] < s * lim && s * Q[3 * b + k] < s * lim && s * Q[3 * c + k] < s * lim) { out = true; break; }
      if (out) continue;
      // the face's normal (world) and which way it faces the plate
      const A = new THREE.Vector3().fromBufferAttribute(P, a).applyMatrix4(M), B = new THREE.Vector3().fromBufferAttribute(P, b).applyMatrix4(M), C = new THREE.Vector3().fromBufferAttribute(P, c).applyMatrix4(M);
      const fn = B.sub(A).cross(C.sub(A));
      if (fn.lengthSq() < 1e-30) continue;
      fn.normalize();
      const facing = fn.dot(ez);
      if (Math.abs(facing) < 0.15) continue; // edge-on: it would smear
      // the polygon (projector coordinates + world normal), clipped by the box
      let poly = [a, b, c].map((i) => {
        if (N) n.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); else n.copy(fn);
        if (n.dot(fn) < 0) n.negate();
        return [Q[3 * i], Q[3 * i + 1], Q[3 * i + 2], n.x, n.y, n.z];
      });
      for (const [k, s, lim] of planes) {
        const res = [];
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], q = poly[(i + 1) % poly.length], pin = s * p[k] >= s * lim, qin = s * q[k] >= s * lim;
          if (pin) res.push(p);
          if (pin !== qin) { const f = (lim - p[k]) / (q[k] - p[k]); res.push(p.map((x, j) => x + (q[j] - x) * f)); }
        }
        poly = res;
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;
      const pts = poly.map((p) => {
        const w = o.clone().addScaledVector(ex, p[0]).addScaledVector(ey, p[1]).addScaledVector(ez, p[2]);
        const nn = new THREE.Vector3(p[3], p[4], p[5]).normalize();
        w.addScaledVector(fn, eps); // a hair off the surface
        let u = (p[0] - x0) / (x1 - x0);
        if (facing < 0) u = 1 - u; // seen from behind the plate: the right way round
        return { w, nn, u, v: (p[1] - y0) / (y1 - y0) };
      });
      for (let i = 1; i + 1 < pts.length; i++) for (const p of [pts[0], pts[i], pts[i + 1]]) {
        pos.push(p.w.x, p.w.y, p.w.z); nrm.push(p.nn.x, p.nn.y, p.nn.z); uv.push(p.u, p.v);
      }
    }
    if (pos.length > had) reached.push(mesh);
  }
  if (reach) reach.push(...reached);
  if (!pos.length) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geom;
}

const VS = `precision highp float;
attribute vec3 position; attribute vec3 normal; attribute vec2 paintUv;
uniform mat4 world; uniform mat3 nworld;
varying vec3 vW; varying vec3 vN;
void main() { vW = (world * vec4(position, 1.0)).xyz; vN = nworld * normal; gl_Position = vec4(paintUv * 2.0 - 1.0, 0.0, 1.0); }`;
const FS = `precision highp float;
uniform sampler2D map; uniform vec3 o; uniform vec3 ex; uniform vec3 ey; uniform vec3 ez; uniform vec4 box; uniform float D; uniform float cover; uniform vec4 tint;
varying vec3 vW; varying vec3 vN;
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  if (cover > 0.5) { gl_FragColor = vec4(1.0); return; }
  vec3 p = vW - o;
  float x = dot(p, ex) / dot(ex, ex), y = dot(p, ey) / dot(ey, ey), z = dot(p, ez);
  float f = dot(normalize(vN), ez);
  if (x < box.x || x > box.y || y < box.z || y > box.w || abs(z) > D || abs(f) < 0.08) { gl_FragColor = vec4(0.0); return; }
  float u = (x - box.x) / (box.y - box.x), v = (y - box.z) / (box.w - box.z);
  if (f < 0.0) u = 1.0 - u;
  vec4 c = texture2D(map, vec2(u, v)) * tint;
  gl_FragColor = vec4(toSrgb(c.rgb), c.a);
}`;

/** Draw the plate's decal into mesh's paint layer (L): rendered in the layer's texture space on the GPU. */
function bakeInto(renderer, plate, real, depth, mesh, L) {
  const g = mesh.geometry, uv = g.attributes[L.uvName || 'uv'];
  if (!uv || !g.attributes.normal) return false;
  const S = L.ctx.canvas.width, pj = projector(plate, depth);
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', g.attributes.position); bg.setAttribute('normal', g.attributes.normal); bg.setAttribute('paintUv', uv);
  if (g.index) bg.setIndex(g.index);
  mesh.updateWorldMatrix(true, false);
  const tint = new THREE.Vector4(1, 1, 1, real.opacity ?? 1);
  if (real.color) { const c = real.color.clone(); tint.set(c.r, c.g, c.b, real.opacity ?? 1); }
  const mat = new THREE.RawShaderMaterial({
    vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    uniforms: {
      map: { value: real.map }, o: { value: pj.o }, ex: { value: pj.ex }, ey: { value: pj.ey }, ez: { value: pj.ez },
      box: { value: new THREE.Vector4(pj.x0, pj.x1, pj.y0, pj.y1) }, D: { value: pj.D }, cover: { value: 0 }, tint: { value: tint },
      world: { value: mesh.matrixWorld }, nworld: { value: new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld) },
    },
  });
  const scene = new THREE.Scene(), m = new THREE.Mesh(bg, mat), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  m.frustumCulled = false; scene.add(m);
  const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.UnsignedByteType, colorSpace: THREE.NoColorSpace });
  const prevRT = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha(), prevAuto = renderer.autoClear;
  const read = (cover) => {
    mat.uniforms.cover.value = cover;
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.autoClear = true;
    renderer.render(scene, cam);
    const buf = new Uint8Array(S * S * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, S, S, buf);
    return buf;
  };
  let px, cov;
  try { px = read(0); cov = read(1); } finally {
    renderer.setRenderTarget(prevRT); renderer.setClearColor(prevClear, prevA); renderer.autoClear = prevAuto;
    rt.dispose(); mat.dispose(); bg.dispose();
  }
  // a few texels past each piece's edge (texture filtering would show a seam): from the covered neighbours
  for (let pass = 0; pass < 3; pass++) {
    const nc = cov.slice(), np = px.slice();
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      if (cov[i + 3]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= S || Y >= S) continue;
        const j = (Y * S + X) * 4;
        if (!cov[j + 3]) continue;
        for (let q = 0; q < 4; q++) np[i + q] = px[j + q];
        nc[i + 3] = 255; break;
      }
    }
    px = np; cov = nc;
  }
  let any = false;
  for (let i = 3; i < px.length; i += 4) if (px[i]) { any = true; break; }
  if (!any) return false;
  // onto the layer (rows flipped: the canvas's top is v = 1), over the paint it has
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const img = cv.getContext('2d').createImageData(S, S);
  for (let y = 0; y < S; y++) img.data.set(px.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4);
  cv.getContext('2d').putImageData(img, 0, 0);
  L.ctx.drawImage(cv, 0, 0);
  L.tex.userData.painted = true; // (as a brush stroke: Material shows it, the session keeps it)
  L.tex.needsUpdate = true;
  return true;
}

export class Decals {
  constructor(app) {
    this.app = app;
    this.root = new THREE.Group();
    this.root.name = 'Decals';
    this.root.userData.decalRoot = true;
    app.viewer.content.add(this.root);
    this.results = new Map(); // plate → { mesh, key, t }
    this._scan = 0;
    app.viewer.onUpdate(() => this.update());
  }

  /** A layer's key for Only these (kept with the session): model number : layer path. */
  keyOf(o) {
    const e = this.app.models.entryOf(o);
    return e ? `${this.app.models.entries.indexOf(e)}:${this.app.layerPath(e, o)}` : '';
  }

  /** The selected image plate (one), or null. */
  plateOf(sel) { return sel.length === 1 && sel[0]?.isMesh && sel[0].userData.imagePlate ? sel[0] : null; }

  /** What a decal is projected onto: the shown meshes of the scene but plates that are decals and decals. */
  targets() {
    const out = [], scene = this.app.viewer.content;
    scene.traverseVisible((o) => {
      if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.userData.noCollide || o.userData.decalPart || o.userData.boolHidden || o.userData.measure || o.userData.lookPart || o.userData.symPlane) return;
      if (o.userData.decal?.on) return;
      if (within(o, this.root)) return;
      out.push(o);
    });
    return out;
  }

  /** Each frame: decals follow their plates and what they lie on; plates show see-through while selected. */
  update(force = false) {
    const app = this.app, scene = app.viewer.scene, now = performance.now();
    if (now - this._scan > 600) { // plates that came another way (a duplicate, an undo, the session): live too
      this._scan = now;
      for (const e of app.models.entries) e.inner.traverse((o) => { if (o.userData.decal && !PLATES.has(o)) PLATES.add(o); });
    }
    const sel = app.tree?.selection || [];
    let targets = null, collide = false;
    for (const plate of [...PLATES]) {
      const rec = plate.userData.decal, on = !!rec?.on && within(plate, scene);
      let r = this.results.get(plate);
      if (!on) { // a plate again
        if (r) { this.root.remove(r.mesh); r.mesh?.geometry.dispose(); this.results.delete(plate); collide = true; }
        const real = REAL.get(plate);
        if (real) { plate.material = real; REAL.delete(plate); }
        if (!within(plate, scene) || !rec) PLATES.delete(plate);
        continue;
      }
      // the plate: see-through while selected, else hidden (it still takes clicks)
      if (!plate.material?.userData?.decalStand) REAL.set(plate, plate.material);
      const real = REAL.get(plate), want = standIn(real, sel.includes(plate) && !app.meshEdit ? 'ghost' : 'hidden');
      if (plate.material !== want) plate.material = want;
      // the decal: worked out again when the plate, its depth or what is under it moved or changed
      targets ||= this.targets();
      plate.updateWorldMatrix(true, false);
      const only = rec.only ? new Set(rec.only) : null;
      const mine = only ? targets.filter((m) => only.has(this.keyOf(m))) : targets;
      let key = `${rec.depth}|${rec.only ? rec.only.join(',') : '*'}|${plate.matrixWorld.elements.map((x) => x.toFixed(5)).join(',')}|${real.uuid}|${targets.length}`;
      let h = 0;
      for (const m of mine) { const e = m.matrixWorld.elements; h = (h * 31 + (m.geometry.attributes.position?.version || 0) + m.geometry.id * 7 + e[12] * 13 + e[13] * 17 + e[14] * 19 + e[0] + e[5] * 3 + e[10] * 5 + e[1] * 11) % 1e9; }
      key += `|${h.toFixed(4)}`;
      if (!r) this.results.set(plate, (r = { mesh: null, key: '', t: 0 }));
      if (r.key !== key && (force || now - r.t > 120)) {
        r.key = key; r.t = now;
        let g = null;
        // (the layers within reach: worked out over all of them, for the list in the panel)
        const reach = [];
        try { g = decalGeometry(plate, rec.depth, only ? targets : mine, reach); } catch (err) { console.warn('decal', err); }
        if (only && g) { g.dispose(); g = null; try { g = decalGeometry(plate, rec.depth, mine); } catch (err) { console.warn('decal', err); } }
        const rk = reach.map((m) => m.id).join(',');
        if (rk !== r.reachKey) { r.reachKey = rk; r.reach = reach; if (sel.includes(plate) && r.key && !force) app.renderSelection(); } // (the panel's list)
        if (r.mesh) { this.root.remove(r.mesh); r.mesh.geometry.dispose(); r.mesh.material.dispose(); r.mesh = null; }
        if (g) {
          const mat = real.clone();
          mat.side = THREE.FrontSide; mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -4;
          mat.transparent = true; mat.depthWrite = false; mat.alphaTest = Math.max(mat.alphaTest || 0, 0.01);
          mat.userData = { ...real.userData, decalMat: true };
          const m = new THREE.Mesh(g, mat);
          m.name = `${plate.name} (decal)`;
          m.renderOrder = 2;
          m.userData = { decalPart: true, src: plate, noCollide: true };
          m.matrixAutoUpdate = false;
          this.root.add(m);
          r.mesh = m;
        }
      }
      if (r.mesh) {
        this.root.updateWorldMatrix(true, false);
        r.mesh.matrix.copy(this.root.matrixWorld).invert(); // (its points are in the world)
        r.mesh.matrixWorldNeedsUpdate = true;
        r.mesh.visible = isShown(plate, scene);
      }
    }
    for (const [p, r] of [...this.results]) if (!PLATES.has(p)) { if (r.mesh) this.root.remove(r.mesh); this.results.delete(p); }
    if (collide) app.scheduleColliderRebuild?.();
  }

  /** Object panel → Decal (an image plate selected). */
  sectionHtml(sel) {
    const p = this.plateOf(sel);
    if (!p) return '';
    const rec = p.userData.decal, on = !!rec?.on, d = rec?.depth ?? 0.25;
    return `<div class="divider"></div><div class="section-title">Decal</div>
      <div class="row"><label for="decal-on" title="Project the image onto the surfaces in front of and behind the plate, like a sticker — it follows the plate as you move, turn or size it">Decal on the surfaces</label><input id="decal-on" type="checkbox" class="switch" role="switch" data-decal-on${on ? ' checked' : ''}></div>
      ${on ? `${this.layersHtml(p)}<div class="paint-row paint-sliders"><label title="How far in front of and behind the plate the image reaches, as a share of the plate's size — less: only the nearest surface (Shift: 5% steps)">Depth <input type="range" data-decal-depth min="0.02" max="1" step="0.01" value="${d}"><output>${Math.round(d * 100)}%</output></label></div>
      <div class="paint-row"><button type="button" class="btn small" data-decal-bake title="The decal becomes paint on the surfaces it lies on — drawn into their paint layer as the Paint brush paints (Material → Paint shows it, Clear takes it off); the decal turns off and its plate hides · ⌘Z brings it back">Bake to paint layer</button></div>
      <p class="muted decal-tip">Move, turn or size the plate (it shows see-through while selected): the decal follows. Shift: 5% steps.</p>` : ''}`;
  }

  /** On: All layers / Only these — the chosen layers as chips (× takes one off) and Pick: click layers in the view. */
  layersHtml(p) {
    const rec = p.userData.decal, only = rec.only || null, picking = this.app.decalPick === p;
    const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const seg = (id, label, title) => `<button role="radio" aria-checked="${(id === 'only') === !!only}" class="${(id === 'only') === !!only ? 'active' : ''}" data-decal-mode="${id}" title="${title}">${label}</button>`;
    const chips = (only || []).map((k) => { const m = this.objectOf(k), n = m ? m.name || m.parent?.name || 'Mesh' : 'A layer that is gone'; return `<span class="decal-chip${m ? '' : ' gone'}" title="${esc(n)}"><span>${esc(n)}</span><button type="button" class="icon-btn" data-decal-rm="${esc(k)}" title="Take ${esc(n)} off — the decal leaves it" aria-label="Remove ${esc(n)}">${icon('close')}</button></span>`; }).join('');
    return `<div class="paint-row"><span class="decal-l">On</span><div class="segmented paint-mode" role="radiogroup" aria-label="Decal on">
        ${seg('all', 'All layers', 'Every surface within reach gets the decal')}${seg('only', 'Only these', 'Only the layers you pick in the view — the others under the plate stay clean')}</div></div>
      ${only ? `<div class="decal-chips">${chips || '<span class="muted decal-tip">No layer yet — pick them in the view.</span>'}</div>
      <div class="paint-row"><button type="button" class="btn small${picking ? ' primary' : ''}" data-decal-pick aria-pressed="${picking}" title="${picking ? 'Done picking (Esc)' : 'Click layers in the view to add them (click one again: off) — as many as you like; Esc when done'}">${icon('pick')} ${picking ? 'Done picking' : 'Pick in view'}</button></div>` : ''}`;
  }

  /** Pick in view: clicks add / remove layers (p: the plate, or null to stop). The plate lets clicks through meanwhile. */
  setPicking(p) {
    const app = this.app, was = app.decalPick;
    if (was === p) return;
    if (was) { delete was.userData.noCollide; }
    app.decalPick = p || null;
    if (p) { p.userData.noCollide = true; if (!app.mode.orbit) app.setMode('orbit'); app.toast('Click the layers the decal goes on (again: off) · Esc when done', '', 2400); }
    document.body.classList.toggle('decal-pick', !!p);
    app.scheduleColliderRebuild?.();
    app.updateHud(); app.renderSelection();
  }

  /** A click in the view while picking: the layer under it on or off. */
  pickAt(o) {
    const p = this.app.decalPick;
    if (!p || !o?.isMesh || o === p || o.userData.decalPart) return;
    const k = this.keyOf(o);
    if (!k) return;
    const cur = p.userData.decal.only || [], has = cur.includes(k);
    this.setOnly(p, has ? cur.filter((x) => x !== k) : [...cur, k], has ? `Decal off ${o.name || 'layer'}` : `Decal on ${o.name || 'layer'}`);
    this.app.toast(has ? `${o.name || 'Layer'} taken off` : `${o.name || 'Layer'} added`, '', 900);
  }

  /** The layer of a key (model number : layer path), or null. */
  objectOf(k) {
    const [i, path] = k.split(':'), e = this.app.models.entries[+i];
    if (!e) return null;
    let o = e.inner;
    for (const j of path ? path.split('/') : []) { o = o?.children[+j]; if (!o) return null; }
    return o;
  }

  /** A change of rec.only (one ⌘Z, kept with the session). */
  setOnly(p, next, label) {
    const app = this.app, rec = p.userData.decal, was = rec.only ? rec.only.slice() : null;
    const put = (v) => { if (v) rec.only = v.slice(); else delete rec.only; app.session.saveState(); this.update(true); app.renderSelection(); };
    put(next);
    const undo = () => { put(was); app.toast(`${label} undone`, '', 1000); return () => { put(next); return undo; }; };
    app.pushUndo({ undo });
  }

  bind(el, sel) {
    const p = this.plateOf(sel);
    if (!p) return;
    for (const b of el.querySelectorAll('[data-decal-mode]')) b.onclick = () => {
      const only = b.dataset.decalMode === 'only';
      if (only === !!p.userData.decal.only) return;
      // Only these starts empty, picking: click the layers in the view
      this.setOnly(p, only ? [] : null, only ? 'Decal: only these layers' : 'Decal: all layers');
      this.setPicking(only ? p : null);
    };
    el.querySelector('[data-decal-bake]')?.addEventListener('click', () => this.bake(p));
    el.querySelector('[data-decal-pick]')?.addEventListener('click', () => this.setPicking(this.app.decalPick === p ? null : p));
    for (const b of el.querySelectorAll('[data-decal-rm]')) b.onclick = () => {
      const k = b.dataset.decalRm;
      this.setOnly(p, (p.userData.decal.only || []).filter((x) => x !== k), 'Decal layer off');
    };
    const sw = el.querySelector('[data-decal-on]');
    if (sw) sw.onchange = () => this.setOn(p, sw.checked);
    const r = el.querySelector('[data-decal-depth]');
    if (r) {
      let start = null;
      r.addEventListener('pointerdown', () => { start = p.userData.decal?.depth ?? 0.25; });
      r.addEventListener('input', () => {
        if (start == null) start = p.userData.decal?.depth ?? 0.25;
        let v = +r.value;
        if (shiftDown) { v = Math.max(0.05, Math.round(v / 0.05) * 0.05); r.value = v; }
        p.userData.decal.depth = v; r.nextElementSibling.textContent = `${Math.round(v * 100)}%`;
        this.update(true);
      });
      r.addEventListener('change', () => {
        const was = start ?? p.userData.decal.depth, now = p.userData.decal.depth;
        start = null;
        if (was === now) return;
        this.app.session.saveState();
        const put = (v) => { p.userData.decal.depth = v; this.app.session.saveState(); this.update(true); this.app.renderSelection(); };
        const undo = () => { put(was); this.app.toast('Decal depth undone', '', 1000); return () => { put(now); return undo; }; };
        this.app.pushUndo({ undo });
      });
    }
  }

  /** Bake to paint layer: the decal drawn into the paint layer of each surface it lies on; decal off, plate hidden (one ⌘Z). */
  bake(p) {
    const app = this.app, rec = p.userData.decal, real = REAL.get(p) || p.material;
    if (!rec?.on || !real?.map) return;
    this.setPicking(null);
    const only = rec.only ? new Set(rec.only) : null, all = this.targets(), mine = only ? all.filter((m) => only.has(this.keyOf(m))) : all;
    const reach = [];
    try { decalGeometry(p, rec.depth, mine, reach)?.dispose(); } catch (err) { console.warn(err); }
    if (!reach.length) { app.toast('The decal lies on no surface — nothing to bake', 'warn', 2000); return; }
    const saved = [], noUv = [];
    for (const mesh of reach) {
      const g = mesh.geometry;
      if (!g.attributes.uv) { noUv.push(mesh); continue; }
      const L = ensureLayer(g, mesh.userData.origMaterial ?? mesh.material, app.viewer.renderer);
      const W = L.ctx.canvas.width, before = L.ctx.getImageData(0, 0, W, W);
      let ok = false;
      try { ok = bakeInto(app.viewer.renderer, p, real, rec.depth, mesh, L); } catch (err) { console.warn('decal bake', err); }
      if (ok) saved.push({ L, before, after: L.ctx.getImageData(0, 0, W, W) });
    }
    if (!saved.length) { app.toast(noUv.length ? 'These surfaces have no texture coordinates to paint on' : 'Nothing baked', 'warn', 2400); return; }
    const put = (k, on) => {
      for (const x of saved) { x.L.ctx.putImageData(x[k], 0, 0); x.L.tex.needsUpdate = true; }
      rec.on = on; p.visible = on;
      app.session.saveState(); this.update(true); app.scheduleColliderRebuild?.(); app.tree.render(); app.renderSelection();
    };
    put('after', false);
    const n = saved.length;
    app.toast(`Decal baked into the paint layer of ${n} layer${n > 1 ? 's' : ''}${noUv.length ? ` (${noUv.length} without texture coordinates skipped)` : ''} — its plate is hidden · ⌘Z undoes`, '', 3200);
    const undo = () => { put('before', true); app.toast('Bake undone', '', 1000); return () => { put('after', false); return undo; }; };
    app.pushUndo({ undo });
  }

  /** The switch: the plate a decal or a plate again (one ⌘Z, kept with the session). */
  setOn(p, on) {
    const app = this.app, e = app.models.entryOf(p);
    if (!e) return;
    let rec = p.userData.decal;
    if (!rec) { rec = { decal: app.layerPath(e, p), depth: 0.25, on: false }; e.deleted.push(rec); registerDecal(p, rec); }
    PLATES.add(p);
    if (!on) this.setPicking(null);
    const put = (v) => { rec.on = v; app.session.saveState(); this.update(true); app.scheduleColliderRebuild?.(); app.renderSelection(); };
    put(on);
    if (on && !this.results.get(p)?.mesh) app.toast('Decal: no surface within reach — move the plate onto one or raise Depth', 'warn', 2600);
    else app.toast(on ? 'Decal on — move, turn or size the plate and it follows · ⌘Z undoes' : 'Decal off — a plate again', '', 2200);
    const undo = () => { put(!on); app.toast(on ? 'Decal undone' : 'Decal back', '', 1000); return () => { put(on); return undo; }; };
    app.pushUndo({ undo });
  }
}
