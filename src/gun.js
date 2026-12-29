// Walk mode's Gun (5): click to fire a little ball where the crosshair points (a finger: where it taps), hold to
// keep firing. A ball flies (with gravity), bounces off what it hits and rolls to a stop, and what it hits answers
// by its material's behaviour (behave.js):
// - Breakable: the faces around the hit come off as loose pieces (impacts.js shatter, falling in walkphys.js);
// - Bendable: dented there (Settings → Walk → Physics → Gun makes holes in Bendable things: a hole in the middle, dented round it);
// - Solid: nothing (the ball just bounces off);
// - Detachable: knocked off whatever it is part of (loose or not), whatever its size;
// - none: knocked loose and pushed (things smaller than a few metres you don't stand on), like Grab's loose things.
// Loose things and pieces get pushed by the ball. Balls fade away after a while; leaving walk mode clears them and
// puts everything back (walkphys.js reset). Nothing of it is saved or in the undo history.
import * as THREE from 'three';
import { settings, setSetting } from './settings.js';
import { firstHit, objectForFace } from './physics.js';
import { pieceLife, pieceFade } from './walkphys.js';
import { behaviourOfMesh, isDetachable } from './behave.js';

const SPEED = 40;         // m/s: a ball leaving the gun
const RADIUS = 0.025;     // m (× person size)
const SIZE_MIN = 0.025, SIZE_MAX = 8; // ×: Ball size (gunSize; [ / ] while the Gun is on)
/** The balls' size (× the usual): radius, push (× its square) and the width of dents, shatters and holes. */
export const ballSize = () => THREE.MathUtils.clamp(+settings.gunSize || 1, SIZE_MIN, SIZE_MAX);
/** The crosshair's gap (px) for a ball size: 12 px × size^0.75 from 0.25× up; below, evenly (by the log) down to 1 px at the smallest. */
export function crossGap(size) {
  const at = 12 * 0.25 ** 0.75; // (≈ 4.2 px at 0.25×)
  if (size >= 0.25) return 12 * size ** 0.75;
  return 1 + (at - 1) * Math.max(0, Math.log(size / SIZE_MIN) / Math.log(0.25 / SIZE_MIN));
}
const MASS = 0.25;        // kg: a ball (what it pushes with: MASS × speed)
const RATE = 0.14;        // s between balls while the button is held
const BOUNCE = 0.35;      // the share of its speed a ball keeps bouncing off (across the surface: 0.8)
const FLY_MAX = 3;        // s: a ball that hits nothing (into the sky) goes after this
// (a ball that hit something goes pieceLife() s later (Settings → Walk), shrinking at the end — as shattered pieces do)
const MAX_BALLS = 80;
const PUSH_OUT = 20;      // × the ball's radius: how far a hole's faces are pushed out along the shot before they go
const PLUG_T = 0.25;      // s: how long that takes (fast at first, slowing down)
const THROUGH = 0.25;    // m (× person size): how thick a Bendable thing the ball goes right through (a hole on its far side too)
const HOLE_R = 0.08;      // m (× person size): a hole in a Bendable thing (gunHoles), its edge dented
const SHATTER_R = 0.18;   // m (× person size): the faces this close to the hit come off
const DENT_R = 0.16;      // m (× person size): how wide a dent is
const DENT_DEPTH = 0.05;  // m (× person size) at full speed
const G = 9.81;
const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _ray = new THREE.Ray();

export class WalkGun {
  constructor(app) {
    this.app = app;
    this.balls = [];          // { mesh, v, age (s), hit (s since its first hit, or null), r }
    this.firing = null;       // { pos (null: the crosshair), id, t (s to the next ball) }
    this.group = new THREE.Group(); this.group.name = 'Gun balls';
    this.geo = new THREE.SphereGeometry(1, 12, 8);
    this.mat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.35, metalness: 0.1 });
    this.rc = new THREE.Raycaster();
    this.bind();
  }

  /** Press: fire (and keep firing while held); capture phase on the canvas, like Grab. */
  bind() {
    const app = this.app, cv = app.viewer.renderer.domElement;
    // [ / ] while the Gun is on: smaller / bigger balls (one press: ×1.25; Settings → Walk → Physics → Ball size)
    window.addEventListener('keydown', (e) => {
      if ((e.code !== 'BracketLeft' && e.code !== 'BracketRight') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (app.mode.orbit || !app.walkGun || app.tool || e.target.closest?.('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      const s = ballSize(), n = THREE.MathUtils.clamp(Math.round((e.code === 'BracketRight' ? s * 1.25 : s / 1.25) * 1000) / 1000, SIZE_MIN, SIZE_MAX);
      if (n !== s) setSetting('gunSize', n);
      app.toast?.(`Ball size ${n.toFixed(s < 0.1 || n < 0.1 ? 3 : 2).replace(/\.?0+$/, '')}× — [ smaller · ] bigger`, '', 1200);
    });
    cv.addEventListener('pointerdown', (e) => {
      if (app.mode.orbit || !app.walkGun || app.tool) return;
      if (e.pointerType !== 'mouse' || e.button !== 0 || !app.input.locked) return; // a free mouse: the click captures it first; touch: the action button (input.virtualPress; a drag looks around)
      e.preventDefault(); e.stopImmediatePropagation();
      this.firing = { pos: null, id: e.pointerId, t: RATE };
      this.fire(null);
    }, true);
    window.addEventListener('pointermove', (e) => { const f = this.firing; if (f?.pos && e.pointerId === f.id) f.pos = { x: e.clientX, y: e.clientY }; }, true);
    const up = (e) => { if (this.firing && (e.type === 'blur' || e.pointerId === this.firing.id)) this.firing = null; };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
  }

  get scale() { return this.app.personScale || 1; }

  /** Fire one ball from your eye toward the crosshair (or the screen point pos). */
  fire(pos = null) {
    const app = this.app, cam = app.viewer.camera;
    _o.setFromMatrixPosition(cam.matrixWorld);
    if (pos) {
      const r = app.viewer.renderer.domElement.getBoundingClientRect();
      _d.set((pos.x - r.left) / r.width * 2 - 1, -(pos.y - r.top) / r.height * 2 + 1, 0.5).unproject(cam).sub(_o).normalize();
    } else cam.getWorldDirection(_d);
    if (!this.group.parent) app.viewer.scene.add(this.group);
    const mesh = new THREE.Mesh(this.geo, this.mat);
    const size = ballSize(), r = RADIUS * this.scale * size;
    mesh.scale.setScalar(r);
    mesh.castShadow = true;
    mesh.userData.noCollide = true;
    mesh.position.copy(_o).addScaledVector(_d, r * 4);
    this.group.add(mesh);
    const ball = { mesh, v: _d.clone().multiplyScalar(SPEED * Math.sqrt(this.scale)), age: 0, hit: null, r, size }; // (hit: s since it first hit something)
    this.balls.push(ball);
    while (this.balls.length > MAX_BALLS) this.remove(this.balls[0]);
    app.viewer.requestRender?.();
  }

  /** The crosshair shows the ball size while the Gun is on: four ticks around a gap that grows with the ball (1 px at 0.025×, 12 px at 1×, 64 px at 8×). */
  syncCrosshair() {
    const on = !!this.app.walkGun && !this.app.mode.orbit && !this.app.tool, size = ballSize();
    if (on === this._xOn && size === this._xSize) return;
    this._xOn = on; this._xSize = size;
    document.body.classList.toggle('gun-aim', on);
    const el = on && document.getElementById('crosshair');
    if (el) { const g = Math.round(crossGap(size) * 2) / 2; el.style.setProperty('--gap', `${g}px`); el.classList.toggle('fine', g < 6); } // (fine: 1 px ticks, so a small gap still shows)
  }

  remove(b) { this.balls.splice(this.balls.indexOf(b), 1); b.mesh.removeFromParent(); }

  /** Each walking frame: keep firing while held, move the balls. */
  update(dt) {
    this.syncCrosshair();
    if (!dt || dt <= 0) return;
    const f = this.firing;
    if (f) {
      if (this.app.mode.orbit || !this.app.walkGun || this.app.tool) this.firing = null;
      else if ((f.t -= dt) <= 0) { f.t += RATE; this.fire(f.pos); }
    }
    this.movePlugs(Math.min(dt, 1 / 20));
    if (!this.balls.length) return;
    dt = Math.min(dt, 1 / 20);
    for (const b of [...this.balls]) this.move(b, dt);
    this.app.viewer.requestRender?.();
  }

  /** One ball's frame: fly (in short steps, so it never jumps through a wall), bounce, roll, rest, go. */
  move(b, dt) {
    b.age += dt;
    if (b.hit != null) b.hit += dt;
    const life = pieceLife(), fd = pieceFade();
    if ((b.hit ?? 0) >= life || b.age >= FLY_MAX) { this.remove(b); return; } // gone: half a second after it hit (as shattered pieces), or flown off
    if (b.hit > life - fd) b.mesh.scale.setScalar(b.r * Math.max(0.01, (life - b.hit) / fd));
    if (b.still) return;
    const p = b.mesh.position;
    let left = dt;
    for (let i = 0; i < 4 && left > 1e-5; i++) {
      b.v.y -= G * left;
      const sp = b.v.length(), len = sp * left;
      if (len < 1e-6) break;
      _d.copy(b.v).divideScalar(sp);
      const hit = this.cast(p, _d, len + b.r);
      if (!hit) { p.addScaledVector(_d, len); break; }
      const go = Math.max(0, hit.distance - b.r);
      p.addScaledVector(_d, go);
      left *= 1 - go / len;
      const n = hit.normal;
      if (n.dot(_d) > 0) n.negate();
      const vn = b.v.dot(n);
      b.hit ??= 0;
      if (sp > 3) this.impact(hit, b.v.clone(), b.size || 1, b.r);
      b.v.addScaledVector(n, -vn); // along the surface
      b.v.multiplyScalar(0.8).addScaledVector(n, -vn * BOUNCE);
      p.addScaledVector(n, 0.002);
      if (b.v.length() < 0.6 && n.y > 0.5) { b.still = true; break; }
    }
  }

  /** The first thing on a ray (origin o, unit direction d, up to far): { distance, point, normal, object, faceIndex }. */
  cast(o, d, far) {
    const app = this.app, phys = app.walkPhys;
    let best = null;
    const c = app.collider;
    if (c) {
      _ray.origin.copy(o); _ray.direction.copy(d);
      phys.markSkip();
      const h = firstHit(c, _ray, 0, far);
      if (h) {
        const obj = objectForFace(c, h.faceIndex);
        best = { distance: h.distance, point: h.point.clone(), normal: (h.face?.normal || new THREE.Vector3(0, 1, 0)).clone(), object: obj, faceIndex: -1 };
        if (obj?.isMesh) { // the face of the mesh itself (the collision may be simplified there)
          this.rc.set(o, d); this.rc.near = 0; this.rc.far = far + 0.5;
          const m = this.rc.intersectObject(obj, false)[0];
          if (m && m.distance <= h.distance + 0.5) Object.assign(best, { distance: m.distance, point: m.point, faceIndex: m.faceIndex, normal: m.face.normal.clone().transformDirection(obj.matrixWorld) });
        }
      }
    } else { // no walking collision: the models' meshes themselves
      this.rc.set(o, d); this.rc.near = 0; this.rc.far = far;
      const m = this.rc.intersectObjects(app.models.entries.map((e) => e.wrapper), true).find((x) => x.object.isMesh && x.object.visible && !x.object.userData.lookPart && !phys.skip.has(x.object));
      if (m) best = { distance: m.distance, point: m.point, faceIndex: m.faceIndex, normal: m.face.normal.clone().transformDirection(m.object.matrixWorld), object: m.object };
    }
    // loose things and shattered pieces (where they are now)
    const loose = [...phys.bodies.map((b) => b.obj), ...phys.pieces.map((x) => x.mesh)];
    if (loose.length) {
      this.rc.set(o, d); this.rc.near = 0; this.rc.far = best ? best.distance : far;
      const m = this.rc.intersectObjects(loose, true).find((x) => x.object.isMesh && !x.object.userData.lookPart);
      if (m) best = { distance: m.distance, point: m.point, faceIndex: m.faceIndex, normal: m.face.normal.clone().transformDirection(m.object.matrixWorld), object: m.object };
    }
    // the ground plane
    const gy = app.physGroundY?.() ?? app.walkGroundY?.();
    if (gy != null && d.y < -1e-6) {
      const t = (gy - o.y) / d.y;
      if (t >= 0 && t <= far && (!best || t < best.distance)) best = { distance: t, point: o.clone().addScaledVector(d, t), normal: new THREE.Vector3(0, 1, 0), object: null, faceIndex: -1 };
    }
    return best;
  }

  /** What a ball does to what it hit (v: its velocity). */
  async impact(hit, v, size = 1, r = RADIUS * this.scale * size) {
    const app = this.app, phys = app.walkPhys, m = hit.object;
    if (!m?.isMesh) return;
    // Settings → Walk → Physics → Gun impact (×): the push, the dent's depth, and (by its square root) the dent's
    // and the shattered patch's width and how fast pieces fly
    const P = THREE.MathUtils.clamp(settings.gunPower ?? 1, 0.1, 20), wide = Math.sqrt(P) * size; // (a bigger ball: wider dents, shatters and holes…)
    const J = v.clone().multiplyScalar(MASS * P * size * size), s = this.scale; // (… and a harder push)
    const loose = phys.looseOf(m);
    if (loose?.piece) { phys.impulse(loose.piece.rb, J, hit.point); return; }
    const beh = behaviourOfMesh(m), det = isDetachable(m);
    if (beh === 'solid') return;
    if (beh === 'breakable' && hit.faceIndex >= 0) {
      if (!(await phys.ready())) return;
      const pieces = phys.impacts.shatter(m, hit.faceIndex, hit.point, SHATTER_R * s * wide);
      if (pieces.length) { phys.addPieces(pieces, v.clone().multiplyScalar(wide), app.viewer.scene); if (!loose) phys.floorChanged(m); }
      if (!det) return;
    }
    if (beh === 'bendable') {
      if (settings.gunHoles && hit.faceIndex >= 0 && (await phys.ready())) { // a hole first (its faces fly off as pieces), then the dent round it
        const pieces = phys.impacts.shatter(m, hit.faceIndex, hit.point, HOLE_R * s * wide);
        // right through: the far side of a thin thing (a panel's back, a pipe's other wall within reach) gets its hole too
        const dir = v.clone().normalize(), back = new THREE.Raycaster(hit.point.clone().addScaledVector(dir, 1e-3), dir, 0, THROUGH * s * wide).intersectObject(m, false)[0];
        if (back && back.faceIndex >= 0) pieces.push(...phys.impacts.shatter(m, back.faceIndex, back.point, HOLE_R * s * wide));
        if (pieces.length) { this.plug(pieces, dir, PUSH_OUT * r); if (!loose) phys.floorChanged(m); } // (the hole's faces are pushed out first, then go)
      }
      const k = Math.min(1, v.length() / SPEED);
      phys.impacts.dent(m, hit.point, v.clone().normalize(), Math.min(DENT_DEPTH * s * k * P, DENT_R * s * wide * 0.9), DENT_R * s * wide);
      if (!det) { if (loose) phys.impulse(loose.b.rb, J, hit.point); return; }
    }
    if (det) { // it comes off whatever it is part of (always, whatever its size) — after its dent or broken faces; with its group (walkphys unit)
      if (m.geometry?.index?.count === 0 && !loose) return; // (nothing left of it)
      const u = phys.unit(m);
      if (loose) { const nb = loose.b.obj === u || isInsideOf(loose.b.obj, u) ? loose.b : phys.detach(u, loose.b); phys.impulse(nb.rb, J, hit.point); return; }
      phys.knock(u, hit.point, J, true);
      return;
    }
    if (loose) { phys.impulse(loose.b.rb, J, hit.point); return; }
    if (settings.gunKnocks !== false) phys.knock(app.grabTarget(m), hit.point, J);
  }

  /** Leaving walk mode: no balls. */
  /** A hole's faces (shatter's pieces): pushed along dir by dist, slowing down, then gone. */
  plug(pieces, dir, dist) {
    const grp = new THREE.Group(); grp.name = 'Gun hole';
    for (const p of pieces) {
      const mat = (Array.isArray(p.material) ? p.material[0] : p.material);
      const mm = new THREE.Mesh(p.geometry, mat); mm.position.copy(p.centre); mm.userData.noCollide = true; mm.raycast = () => {};
      grp.add(mm);
    }
    this.group.add(grp);
    if (!this.group.parent) this.app.viewer.scene.add(this.group);
    (this.plugs ||= []).push({ grp, dir: dir.clone(), dist, t: 0 });
  }

  /** Each frame: the hole plugs travel out and go at the end. */
  movePlugs(dt) {
    if (!this.plugs?.length) return;
    for (const pl of [...this.plugs]) {
      pl.t += dt;
      const f = Math.min(1, pl.t / PLUG_T), e = 1 - (1 - f) ** 3; // (ease-out)
      pl.grp.position.copy(pl.dir).multiplyScalar(e * pl.dist);
      if (f >= 1) this.dropPlug(pl);
    }
    this.app.viewer.requestRender?.();
  }

  dropPlug(pl) { this.plugs.splice(this.plugs.indexOf(pl), 1); pl.grp.removeFromParent(); pl.grp.traverse((o) => o.geometry?.dispose()); }

  reset() { this.firing = null; for (const b of [...this.balls]) this.remove(b); for (const pl of [...(this.plugs || [])]) this.dropPlug(pl); this.group.removeFromParent(); }
}

/** Whether a is b or inside it. */
function isInsideOf(a, b) { for (let o = a; o; o = o.parent) if (o === b) return true; return false; }
