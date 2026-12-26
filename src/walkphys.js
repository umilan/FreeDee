// Walk mode physics, simple version: the walk bar's Poke (4) makes the layer you click loose — it falls straight
// down (no tipping or rolling) until it lands on the floor, the ground or another loose thing, and you push loose
// things by walking into them, by weight: you weigh what a person of your eye height weighs (BMI 22), a thing what
// its volume of one material weighs (Settings density, all the same for now). A light chair moves with you, a heavy
// cupboard hardly — you get pushed back instead. Pushed off an edge, things fall again. Loose things leave the
// walking collision (they collide here instead). Leaving walk mode puts everything back where it was; nothing of
// this is saved or in the undo history.
import * as THREE from 'three';
import { settings } from './settings.js';
import { objectForFace } from './physics.js';

const G = 9.81;            // m/s²
const FRICTION = 0.6;      // sliding things slow down by FRICTION · g
const SLEEP_V = 0.02;      // m/s: slower than this on the floor and the thing rests
const STEP_ON = 0.15;      // m (× person size): a loose thing lower than this above your feet is stepped onto, higher ones get pushed
const _ray = new THREE.Ray(), _b = new THREE.Box3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

export class WalkPhysics {
  constructor(app) {
    this.app = app;
    this.bodies = [];  // { obj, local0, wpos0, box0, d (world shift), v, mass, h, rest }
  }

  get active() { return this.bodies.length > 0; }

  /** You (kg): a person whose eyes are at your eye height — height ≈ eye / 0.936, weight = 22 · height². */
  playerMass() {
    const h = this.app.eyeHeight / 0.936;
    return 22 * h * h;
  }

  /**
   * Poke: the layer becomes loose and falls. hit: the pick under the crosshair (for the toast). Refused for what
   * you stand on (the floor would go) and for whole models that hold the floor.
   */
  async poke(obj, hit) {
    const app = this.app;
    if (!obj || this.bodies.some((b) => b.obj === obj || isInside(obj, b.obj) || isInside(b.obj, obj))) {
      const b = this.bodies.find((x) => x.obj === obj);
      if (b) { b.v.y = Math.max(b.v.y, 1.2); b.rest = false; } // poked again: a little hop
      return;
    }
    const under = this.underPlayer();
    if (under && (under === obj || isInside(under, obj))) { app.toast('You are standing on it — step off first', '', 1600); return; }
    obj.updateWorldMatrix(true, true);
    const box0 = new THREE.Box3().setFromObject(obj);
    if (box0.isEmpty()) return;
    const size = box0.getSize(new THREE.Vector3());
    const vol = volumeOf(obj, size), mass = Math.max(0.05, vol * (settings.walkDensity || 500));
    // out of the walking collision: loose things collide here
    const meshes = [];
    obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart) { meshes.push([m, m.userData.noCollide]); m.userData.noCollide = true; } });
    const body = { obj, meshes, local0: obj.position.clone(), wpos0: obj.getWorldPosition(new THREE.Vector3()), box0, d: new THREE.Vector3(), v: new THREE.Vector3(), mass, h: size.y, rest: false };
    // a nudge away from you
    const fwd = app.viewer.camera.getWorldDirection(_v).setY(0);
    if (fwd.lengthSq() > 1e-6) body.v.addScaledVector(fwd.normalize(), 0.6 * this.playerMass() / (this.playerMass() + mass));
    this.bodies.push(body);
    await app.rebuildCollider(true);
    app.toast(`${obj.name || 'It'} is loose · ${fmtKg(mass)} (you: ${fmtKg(this.playerMass())}) — walk into it to push · back in place when you leave walk mode`, '', 2600);
  }

  /** The layer the player stands on (from the walking collision), or null. */
  underPlayer() {
    const app = this.app, c = app.collider, p = app.player;
    if (!c) return null;
    _ray.origin.set(p.feet.x, p.feet.y + 0.2, p.feet.z); _ray.direction.set(0, -1, 0);
    const hit = c.geometry.boundsTree.raycastFirst(_ray, THREE.DoubleSide, 0, 0.6);
    return hit ? objectForFace(c, hit.faceIndex) : null;
  }

  /** Each walking frame, after the player moved: falls, slides, pushes. */
  step(dt, player) {
    if (!this.bodies.length || dt <= 0) return;
    dt = Math.min(dt, 0.05);
    const mp = this.playerMass();
    for (const b of this.bodies) this.pushByPlayer(b, player, mp, dt);
    this.separate();
    for (const b of this.bodies) if (!b.rest) this.fall(b, dt);
    this.standOn(player);
  }

  /** The body's box now (world). */
  box(b, out = _b) { return out.copy(b.box0).translate(b.d); }

  /** Gravity, sliding with friction, landing on what is under it. */
  fall(b, dt) {
    const bx = this.box(b, new THREE.Box3());
    // sliding: friction slows it down; blocked by walls
    const hv = Math.hypot(b.v.x, b.v.z);
    if (hv > 0) {
      const slow = b.ground ? FRICTION * G * dt : 0;
      const k = hv > slow ? (hv - slow) / hv : 0;
      b.v.x *= k; b.v.z *= k;
      this.slide(b, b.v.x * dt, b.v.z * dt);
    }
    b.v.y -= G * dt;
    const dy = b.v.y * dt;
    const support = this.supportUnder(b, this.box(b, bx), Math.max(0.05, -dy + 0.02));
    const bottom = bx.min.y;
    if (support != null && bottom + dy <= support + 1e-4) {
      b.d.y += support - bottom; b.v.y = 0; b.ground = true;
      if (Math.hypot(b.v.x, b.v.z) < SLEEP_V) { b.v.set(0, 0, 0); b.rest = true; }
    } else { b.d.y += dy; b.ground = false; }
    const gy = this.app.groundY;
    if (gy != null && bx.min.y < gy - 200) { b.d.set(0, 0, 0); b.v.set(0, 0, 0); b.rest = true; } // fell out of the world: back
    this.place(b);
  }

  /** The highest floor under the body's footprint (walking collision, the ground, other loose things), or null. */
  supportUnder(b, bx, reach) {
    const app = this.app, c = settings.collisions ? app.collider : null;
    const up = Math.min(0.3, b.h * 0.5) + 0.01; // look from a bit inside its bottom (a floor it sank into)
    let best = null;
    if (c) {
      const ix = (bx.max.x - bx.min.x) * 0.4, iz = (bx.max.z - bx.min.z) * 0.4, cx = (bx.min.x + bx.max.x) / 2, cz = (bx.min.z + bx.max.z) / 2;
      for (const [sx, sz] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        _ray.origin.set(cx + sx * ix, bx.min.y + up, cz + sz * iz); _ray.direction.set(0, -1, 0);
        const hit = c.geometry.boundsTree.raycastFirst(_ray, THREE.DoubleSide, 0, up + reach);
        if (hit && (best == null || hit.point.y > best)) best = hit.point.y;
      }
    }
    const gy = app.walkGroundY?.();
    if (gy != null && bx.min.y - reach <= gy && (best == null || gy > best)) best = gy;
    for (const o of this.bodies) { // standing on another loose thing
      if (o === b) continue;
      const ob = this.box(o, new THREE.Box3());
      if (ob.max.x <= bx.min.x || ob.min.x >= bx.max.x || ob.max.z <= bx.min.z || ob.min.z >= bx.max.z) continue;
      if (ob.max.y <= bx.min.y + up && ob.max.y >= bx.min.y - reach && (best == null || ob.max.y > best)) best = ob.max.y;
    }
    return best;
  }

  /** Move the body sideways unless a wall (the walking collision, a bit above its bottom) is in the way. */
  slide(b, dx, dz) {
    const c = settings.collisions ? this.app.collider : null;
    const free = (x, z) => {
      if (!c) return true;
      const bx = this.box(b, _b).translate(_v.set(x, 0, z));
      bx.min.y += Math.min(0.15, b.h * 0.3); // (the floor under it, small steps: not walls)
      if (bx.min.y >= bx.max.y) return true;
      return !c.geometry.boundsTree.shapecast({ intersectsBounds: (box) => box.intersectsBox(bx), intersectsTriangle: (tri) => bx.intersectsTriangle(tri) });
    };
    let moved = false;
    if (free(dx, dz)) { b.d.x += dx; b.d.z += dz; moved = true; }
    else {
      if (dx && free(dx, 0)) { b.d.x += dx; moved = true; } else b.v.x = 0;
      if (dz && free(0, dz)) { b.d.z += dz; moved = true; } else b.v.z = 0;
    }
    if (moved) { b.rest = false; this.place(b); }
    return moved;
  }

  /** You walking into a loose thing: the two give way by weight (it moves, or you are pushed back). */
  pushByPlayer(b, player, mp, dt) {
    const p = player.feet, r = player.radius, bx = this.box(b, _b);
    if (p.y + player.height <= bx.min.y || p.y >= bx.max.y - STEP_ON * this.app.personScale) return; // above or below it (low things: stepped onto)
    // the nearest point of its footprint to you
    const qx = THREE.MathUtils.clamp(p.x, bx.min.x, bx.max.x), qz = THREE.MathUtils.clamp(p.z, bx.min.z, bx.max.z);
    let nx = p.x - qx, nz = p.z - qz, dist = Math.hypot(nx, nz), depth;
    if (dist > 1e-6) { if (dist >= r) return; nx /= dist; nz /= dist; depth = r - dist; }
    else { // your centre inside its footprint: out the nearest side
      const s = [[p.x - bx.min.x, -1, 0], [bx.max.x - p.x, 1, 0], [p.z - bx.min.z, 0, -1], [bx.max.z - p.z, 0, 1]].sort((a, c) => a[0] - c[0])[0];
      nx = s[1]; nz = s[2]; depth = s[0] + r;
    }
    const mb = b.mass, kb = mp / (mp + mb); // its share of the give
    const want = depth * kb;
    const ok = this.slide(b, -nx * want, -nz * want);
    const back = ok ? depth - want : depth; // blocked by a wall: you take all of it
    p.x += nx * back; p.z += nz * back;
    // it keeps some of your speed (light things slide on a little)
    const mv = this.app.moveVel;
    if (ok && mv) {
      const into = -(mv.x * nx + mv.z * nz);
      if (into > 0) { const vn = into * kb, cur = -(b.v.x * nx + b.v.z * nz); if (vn > cur) { b.v.x -= nx * (vn - cur); b.v.z -= nz * (vn - cur); } }
      b.rest = false;
    }
  }

  /** Loose things that overlap side by side push each other apart (by weight). */
  separate() {
    const n = this.bodies.length;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = this.bodies[i], c = this.bodies[j], A = this.box(a, new THREE.Box3()), B = this.box(c, new THREE.Box3());
      if (!A.intersectsBox(B)) continue;
      const oy = Math.min(A.max.y, B.max.y) - Math.max(A.min.y, B.min.y);
      const ox = Math.min(A.max.x, B.max.x) - Math.max(A.min.x, B.min.x), oz = Math.min(A.max.z, B.max.z) - Math.max(A.min.z, B.min.z);
      if (oy <= 0.02 || ox <= 0 || oz <= 0) continue;
      if (oy < Math.min(ox, oz)) continue; // one on top of the other: landing handles it
      const ka = c.mass / (a.mass + c.mass);
      if (ox < oz) { const s = Math.sign((A.min.x + A.max.x) - (B.min.x + B.max.x)) || 1; this.slide(a, s * ox * ka, 0); this.slide(c, -s * ox * (1 - ka), 0); }
      else { const s = Math.sign((A.min.z + A.max.z) - (B.min.z + B.max.z)) || 1; this.slide(a, 0, s * oz * ka); this.slide(c, 0, -s * oz * (1 - ka)); }
      a.rest = c.rest = false;
    }
  }

  /** You can stand on a loose thing (a low one you walk onto, or one you land on). */
  standOn(player) {
    const p = player.feet, r = player.radius * 0.7;
    for (const b of this.bodies) {
      const bx = this.box(b, _b);
      if (p.x < bx.min.x - r || p.x > bx.max.x + r || p.z < bx.min.z - r || p.z > bx.max.z + r) continue;
      const top = bx.max.y;
      if (top <= p.y + STEP_ON * this.app.personScale && top >= p.y - 0.15 && player.velocity.y <= 0) {
        p.y = top; player.velocity.y = 0; player.onGround = true; player.groundTime = 0;
      }
    }
  }

  /** Show the body where it is now (its world shift → its own position, in its parent's space). */
  place(b) {
    const par = b.obj.parent;
    if (!par) return;
    par.updateWorldMatrix(true, false);
    b.obj.position.copy(par.worldToLocal(_w.copy(b.wpos0).add(b.d)));
    b.obj.updateMatrixWorld(true);
  }

  /** Run fn with every loose thing in its place (for saving the session), then back where they are. */
  atRest(fn) {
    if (!this.bodies.length) return fn();
    const now = this.bodies.map((b) => b.obj.position.clone());
    for (const b of this.bodies) b.obj.position.copy(b.local0);
    try { return fn(); } finally { this.bodies.forEach((b, i) => { b.obj.position.copy(now[i]); b.obj.updateMatrixWorld(true); }); }
  }

  /** Leaving walk mode (or another scene): everything back where it was, the walking collision with it again. */
  reset() {
    if (!this.bodies.length) return;
    for (const b of this.bodies) {
      b.obj.position.copy(b.local0); b.obj.updateMatrixWorld(true);
      for (const [m, was] of b.meshes) { if (was === undefined) delete m.userData.noCollide; else m.userData.noCollide = was; }
    }
    const n = this.bodies.length;
    this.bodies = [];
    this.app.scheduleColliderRebuild();
    this.app.toast(`${n === 1 ? 'The loose thing is' : `${n} loose things are`} back in place`, '', 1400);
  }
}

/** Is a inside b (or b itself)? */
function isInside(a, b) { for (let o = a; o; o = o.parent) if (o === b) return true; return false; }

/**
 * Volume (m³) of everything in obj: its closed meshes by their signed volume; an open or flat one (a scan, a plane)
 * counts as a third of its box (as if hollow-ish).
 */
function volumeOf(obj, size) {
  let vol = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  obj.traverse((m) => {
    if (!m.isMesh || m.userData.lookPart) return;
    const g = m.geometry, P = g?.attributes?.position;
    if (!P) return;
    m.updateWorldMatrix(true, false);
    const I = g.index, n = I ? I.count : P.count;
    let v = 0;
    for (let i = 0; i + 2 < n; i += 3) {
      a.fromBufferAttribute(P, I ? I.getX(i) : i).applyMatrix4(m.matrixWorld);
      b.fromBufferAttribute(P, I ? I.getX(i + 1) : i + 1).applyMatrix4(m.matrixWorld);
      c.fromBufferAttribute(P, I ? I.getX(i + 2) : i + 2).applyMatrix4(m.matrixWorld);
      v += a.dot(b.cross(c)) / 6;
    }
    const mb = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3()), boxV = mb.x * mb.y * mb.z;
    vol += Math.abs(v) > boxV * 0.02 && Math.abs(v) <= boxV * 1.01 ? Math.abs(v) : boxV / 3;
  });
  return vol || (size.x * size.y * size.z) / 3;
}

const fmtKg = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} t` : m >= 10 ? `${Math.round(m)} kg` : `${m.toFixed(1)} kg`);
