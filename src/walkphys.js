// Walk mode physics: the walk bar's Poke (4) makes the layer you click loose — a real rigid body (Rapier, loaded the
// first time you poke) that falls, tips over, rolls and stacks on the floor, the ground and other loose things.
// You push loose things by walking into them, by weight: you weigh what a person of your eye height weighs (BMI 22),
// a thing what its volume of one material weighs (Settings key walkDensity, all the same for now). A light chair
// moves and tips, a heavy cupboard stops you like a wall. Poking a loose thing again shoves it. Loose things leave the
// walking collision (Rapier handles them); the floor around them is copied into Rapier from the walking collision.
// Leaving walk mode puts everything back where it was; nothing of this is saved or in the undo history.
import * as THREE from 'three';
import { settings } from './settings.js';
import { objectForFace } from './physics.js';
import { runBusy } from './busy.js';

const G = 9.81;              // m/s²
const STEP_ON = 0.15;        // m (× person size): you step onto loose things lower than this
const MAX_POINTS = 1500;     // per convex hull (a mesh's vertices, thinned out)
const MAX_PARTS = 48;        // more meshes than this in one thing: one hull for all of it
const MAX_STATIC = 600_000;  // triangles of the floor around loose things copied into Rapier
const GRIP = 0.9;            // the most you push with: GRIP × your weight (what your shoes hold on the floor)
const _ray = new THREE.Ray(), _m = new THREE.Matrix4(), _t = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1);

let R = null; // the Rapier module, once loaded
async function rapier() {
  if (!R) { const m = await import('../vendor/rapier/rapier.mjs'); await m.init(); R = m; }
  return R;
}

export class WalkPhysics {
  constructor(app) {
    this.app = app;
    this.bodies = [];   // { obj, start: [pos, quat, scale], offset (world matrix relative to the body), rb, mass, size, meshes }
    this.world = null;
    this.fixed = [];    // the floor's colliders in Rapier
    this.region = null; // the box the floor was copied for
    this.staticKey = null;
  }

  get active() { return this.bodies.length > 0; }

  /** You (kg): a person whose eyes are at your eye height — height ≈ eye / 0.936, weight = 22 · height². */
  playerMass() {
    const h = this.app.eyeHeight / 0.936;
    return 22 * h * h;
  }

  /** Poke: the layer becomes loose and falls; a loose one gets shoved. hit: the pick under the crosshair. */
  async poke(obj, hit) {
    const app = this.app;
    if (!obj) return;
    const dir = app.viewer.camera.getWorldDirection(new THREE.Vector3());
    const mine = this.bodies.find((b) => b.obj === obj || isInside(obj, b.obj));
    if (mine) { this.shove(mine, dir, hit?.point); return; }
    if (this.bodies.some((b) => isInside(b.obj, obj))) { app.toast('Something inside it is already loose', '', 1400); return; }
    const under = this.underPlayer();
    if (under && (under === obj || isInside(under, obj))) { app.toast('You are standing on it — step off first', '', 1600); return; }
    if (!R) { const ok = await runBusy(app, async () => { await rapier(); return true; }, 'Loading physics…'); if (!ok) return; }
    obj.updateWorldMatrix(true, true);
    const box0 = new THREE.Box3().setFromObject(obj);
    if (box0.isEmpty()) return;
    // out of the walking collision: Rapier has it now
    const meshes = [];
    obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart) { meshes.push([m, m.userData.noCollide]); m.userData.noCollide = true; } });
    await app.rebuildCollider(true);
    if (app.mode.orbit) { restoreCollide(meshes); app.scheduleColliderRebuild(); return; } // left walk mode meanwhile
    this.ensureWorld();
    const c0 = box0.getCenter(new THREE.Vector3()), size = box0.getSize(new THREE.Vector3());
    const rb = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c0.x, c0.y, c0.z).setCcdEnabled(true).setLinearDamping(0.05).setAngularDamping(0.2));
    const mass = this.addShapes(obj, rb, c0, box0);
    const b = {
      obj, meshes, rb, mass, size: Math.max(size.x, size.y, size.z),
      start: [obj.position.clone(), obj.quaternion.clone(), obj.scale.clone()],
      offset: new THREE.Matrix4().makeTranslation(-c0.x, -c0.y, -c0.z).multiply(obj.matrixWorld),
    };
    this.bodies.push(b);
    this.staticKey = null; // copy the floor around it
    this.updateStatic();
    this.shove(b, dir, hit?.point);
    app.toast(`${obj.name || 'It'} is loose · ${fmtKg(mass)} (you: ${fmtKg(this.playerMass())}) — walk into it to push, poke again to shove · back in place when you leave walk mode`, '', 2600);
  }

  /** A push from the crosshair: at the point you poked, so a tall thing tips. */
  shove(b, dir, point) {
    const k = Math.min(b.mass, this.playerMass()) * 1.2; // N·s: about a hand's shove
    const p = point || b.rb.translation();
    b.rb.applyImpulseAtPoint({ x: dir.x * k, y: dir.y * k, z: dir.z * k }, { x: p.x, y: p.y, z: p.z }, true);
  }

  /** Rapier's shapes for obj (convex hulls of its meshes, around c0); returns its mass in kg. */
  addShapes(obj, rb, c0, box0) {
    const density = settings.walkDensity || 500;
    const parts = []; // [points (Float32Array, around c0), volume, box]
    const a = new THREE.Vector3();
    const meshes = [];
    obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart && m.geometry?.attributes?.position) meshes.push(m); });
    const pointsOf = (list, max) => {
      let n = 0; for (const m of list) n += m.geometry.attributes.position.count;
      const stride = Math.max(1, Math.ceil(n / max)), out = [];
      for (const m of list) {
        const P = m.geometry.attributes.position;
        for (let i = 0; i < P.count; i += stride) { a.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld).sub(c0); out.push(a.x, a.y, a.z); }
      }
      return new Float32Array(out);
    };
    if (meshes.length && meshes.length <= MAX_PARTS) {
      for (const m of meshes) parts.push([pointsOf([m], MAX_POINTS), meshVolume(m), new THREE.Box3().setFromObject(m)]);
    } else {
      const vol = meshes.reduce((s, m) => s + meshVolume(m), 0);
      parts.push([meshes.length ? pointsOf(meshes, MAX_POINTS * 3) : new Float32Array(), vol, box0.clone()]);
    }
    const total = parts.reduce((s, p) => s + p[1], 0) || 1;
    const mass = Math.max(0.05, total * density);
    for (const [pts, vol, box] of parts) {
      let desc = pts.length >= 12 ? R.ColliderDesc.convexHull(pts) : null;
      if (!desc) { // flat or tiny: a thin box
        const s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()).sub(c0);
        desc = R.ColliderDesc.cuboid(Math.max(s.x / 2, 0.01), Math.max(s.y / 2, 0.01), Math.max(s.z / 2, 0.01)).setTranslation(c.x, c.y, c.z);
      }
      desc.setMass(Math.max(0.01, mass * (vol / total))).setFriction(0.7).setRestitution(0.05);
      this.world.createCollider(desc, rb);
    }
    return mass;
  }

  /** The Rapier world, with you in it as a capsule that pushes (Rapier's character controller). */
  ensureWorld() {
    if (this.world) return;
    this.world = new R.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = 1 / 60;
    this.cc = this.world.createCharacterController(0.01);
    this.cc.setApplyImpulsesToDynamicBodies(false); // (its pushes are far stronger than a person: ours below)
    this.cc.setSlideEnabled(true);
    this.capsule = null;
  }

  /** Your capsule in Rapier (a collider touching nothing itself: only the controller uses it), sized like you. */
  playerCollider(player) {
    const r = player.radius, half = Math.max(0.01, player.height / 2 - r);
    if (this.capsule && this.capsuleSize === `${r}|${half}`) return this.capsule;
    if (this.capsule) this.world.removeCollider(this.capsule, false);
    this.capsule = this.world.createCollider(R.ColliderDesc.capsule(half, r).setCollisionGroups(0x00020000)); // in group 2, colliding with none
    this.capsuleSize = `${r}|${half}`;
    const s = this.app.personScale || 1;
    this.cc.enableAutostep(STEP_ON * s, 0.05 * s, true);
    return this.capsule;
  }

  /** Copy the floor around the loose things from the walking collision into Rapier (again when it changed or they moved away). */
  updateStatic() {
    const app = this.app, c = settings.collisions ? app.collider : null, gy = app.walkGroundY?.() ?? null;
    const now = new THREE.Box3();
    for (const b of this.bodies) { const t = b.rb.translation(); now.expandByPoint(_p.set(t.x, t.y, t.z)); }
    const reach = Math.max(4 * (app.personScale || 1), ...this.bodies.map((b) => b.size * 2));
    const inside = this.region && this.region.containsBox(now.clone().expandByScalar(reach / 2));
    if (this.staticKey && this.staticKey[0] === c && this.staticKey[1] === gy && inside) return;
    for (const f of this.fixed) this.world.removeCollider(f, true);
    this.fixed = [];
    this.region = now.clone().expandByScalar(reach * 2);
    this.staticKey = [c, gy];
    if (c) {
      const v = [];
      const reg = this.region;
      c.geometry.boundsTree.shapecast({
        intersectsBounds: (box) => box.intersectsBox(reg),
        intersectsTriangle: (tri) => {
          if (v.length >= MAX_STATIC * 9 || !reg.intersectsTriangle(tri)) return false;
          v.push(tri.a.x, tri.a.y, tri.a.z, tri.b.x, tri.b.y, tri.b.z, tri.c.x, tri.c.y, tri.c.z);
          return false;
        },
      });
      if (v.length) {
        const idx = new Uint32Array(v.length / 3); for (let i = 0; i < idx.length; i++) idx[i] = i;
        const desc = R.ColliderDesc.trimesh(new Float32Array(v), idx, R.TriMeshFlags.MERGE_DUPLICATE_VERTICES | R.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES);
        if (desc) this.fixed.push(this.world.createCollider(desc.setFriction(0.8)));
      }
    }
    if (gy != null) this.fixed.push(this.world.createCollider(R.ColliderDesc.cuboid(1e4, 1, 1e4).setTranslation(0, gy - 1, 0).setFriction(0.8)));
  }

  /** The layer the player stands on (from the walking collision), or null. */
  underPlayer() {
    const app = this.app, c = app.collider, p = app.player;
    if (!c) return null;
    _ray.origin.set(p.feet.x, p.feet.y + 0.2, p.feet.z); _ray.direction.set(0, -1, 0);
    const hit = c.geometry.boundsTree.raycastFirst(_ray, THREE.DoubleSide, 0, 0.6);
    return hit ? objectForFace(c, hit.faceIndex) : null;
  }

  /** Before the walking frame moves you: where you were. */
  before(player) { if (this.bodies.length) (this.feet0 || (this.feet0 = new THREE.Vector3())).copy(player.feet); }

  /** Each walking frame, after you moved: you against the loose things (pushing them), then the simulation. */
  step(dt, player, noclip) {
    if (!this.bodies.length || !this.world || dt <= 0) return;
    const frameDt = dt;
    dt = Math.min(dt, 1 / 20);
    this.updateStatic();
    const w = this.world;
    if (!noclip && this.feet0) {
      const col = this.playerCollider(player), f0 = this.feet0;
      col.setTranslation({ x: f0.x, y: f0.y + player.height / 2, z: f0.z });
      const want = { x: player.feet.x - f0.x, y: player.feet.y - f0.y, z: player.feet.z - f0.z };
      this.cc.computeColliderMovement(col, want, R.QueryFilterFlags.EXCLUDE_FIXED);
      const got = this.cc.computedMovement();
      player.feet.set(f0.x + got.x, f0.y + got.y, f0.z + got.z);
      if (want.y < 0 && got.y > want.y + 1e-4) { player.velocity.y = 0; player.onGround = true; player.groundTime = 0; } // standing on one
      this.pushes(want, frameDt, dt);
    }
    const n = Math.max(1, Math.ceil(dt * 60 - 0.01));
    w.timestep = dt / n;
    for (let i = 0; i < n; i++) w.step();
    const gy = this.app.groundY;
    for (const b of this.bodies) {
      const t = b.rb.translation();
      if (gy != null && t.y < gy - 200) this.backToStart(b); // fell out of the world
      if (!b.rb.isSleeping() || b.dirty) { this.sync(b); b.dirty = false; }
    }
  }

  /**
   * What you do to the loose things you ran into this frame: walking into one pushes it at the contact point (so a
   * tall thing tips) up to the speed you walk at, with at most GRIP × your weight — a heavy one doesn't move, like a
   * wall; standing on one presses it down with your weight (a plank tips).
   */
  pushes(want, frameDt, dt) {
    const mp = this.playerMass(), seen = new Set();
    for (let i = 0, n = this.cc.numComputedCollisions(); i < n; i++) {
      const c = this.cc.computedCollision(i), rb = c?.collider?.parent();
      if (!rb || !rb.isDynamic() || seen.has(rb.handle)) continue;
      seen.add(rb.handle);
      const nx = c.normal2.x, ny = c.normal2.y, nz = c.normal2.z, pt = c.witness2; // (from you into the thing; on its surface)
      if (ny < -0.6) { rb.applyImpulseAtPoint({ x: 0, y: -mp * G * dt, z: 0 }, pt, true); continue; } // you stand on it
      const h = Math.hypot(nx, nz);
      if (h < 1e-3) continue;
      const ux = nx / h, uz = nz / h;
      const vp = (want.x * ux + want.z * uz) / frameDt; // how fast you walk into it
      if (vp <= 0) continue;
      const v = rb.linvel(), vb = v.x * ux + v.z * uz, mb = rb.mass();
      const j = Math.min(GRIP * mp * G * dt, Math.max(0, vp - vb) * mb);
      if (j > 0) rb.applyImpulseAtPoint({ x: ux * j, y: 0, z: uz * j }, pt, true);
    }
  }

  /** Show the body where Rapier has it: its world matrix, then in its parent's space. */
  sync(b) {
    const t = b.rb.translation(), r = b.rb.rotation();
    _t.compose(_p.set(t.x, t.y, t.z), _q.set(r.x, r.y, r.z, r.w), _one).multiply(b.offset);
    const par = b.obj.parent;
    if (par) { par.updateWorldMatrix(true, false); _m.copy(par.matrixWorld).invert().multiply(_t); } else _m.copy(_t);
    _m.decompose(b.obj.position, b.obj.quaternion, b.obj.scale);
    b.obj.updateMatrixWorld(true);
  }

  /** A body back at its start (it fell out of the world). */
  backToStart(b) {
    const c = new THREE.Vector3().setFromMatrixPosition(_m.copy(b.offset).invert());
    b.rb.setTranslation({ x: c.x, y: c.y, z: c.z }, true); b.rb.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true); b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    b.dirty = true;
  }

  /** Run fn with every loose thing in its place (for saving the session), then back where they are. */
  atRest(fn) {
    if (!this.bodies.length) return fn();
    const now = this.bodies.map((b) => [b.obj.position.clone(), b.obj.quaternion.clone(), b.obj.scale.clone()]);
    const put = (b, [p, q, s]) => { b.obj.position.copy(p); b.obj.quaternion.copy(q); b.obj.scale.copy(s); b.obj.updateMatrixWorld(true); };
    this.bodies.forEach((b) => put(b, b.start));
    try { return fn(); } finally { this.bodies.forEach((b, i) => put(b, now[i])); }
  }

  /** Leaving walk mode (or another scene): everything back where it was, the walking collision with it again. */
  reset() {
    if (!this.bodies.length && !this.world) return;
    const n = this.bodies.length;
    for (const b of this.bodies) {
      const [p, q, s] = b.start;
      b.obj.position.copy(p); b.obj.quaternion.copy(q); b.obj.scale.copy(s); b.obj.updateMatrixWorld(true);
      restoreCollide(b.meshes);
    }
    this.bodies = [];
    this.world?.free();
    this.world = null; this.cc = null; this.capsule = null; this.fixed = []; this.region = null; this.staticKey = null;
    if (n) {
      this.app.scheduleColliderRebuild();
      this.app.toast(`${n === 1 ? 'The loose thing is' : `${n} loose things are`} back in place`, '', 1400);
    }
  }
}

/** Put back the meshes' walking collision as it was before Poke. */
function restoreCollide(meshes) {
  for (const [m, was] of meshes) { if (was === undefined) delete m.userData.noCollide; else m.userData.noCollide = was; }
}

/** Is a inside b (or b itself)? */
function isInside(a, b) { for (let o = a; o; o = o.parent) if (o === b) return true; return false; }

/**
 * Volume (m³) of a mesh: a closed one by its signed volume; an open or flat one (a scan, a plane) a third of its
 * box (as if hollow-ish).
 */
function meshVolume(m) {
  const g = m.geometry, P = g?.attributes?.position;
  if (!P) return 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  m.updateWorldMatrix(true, false);
  const I = g.index, n = I ? I.count : P.count;
  let v = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    a.fromBufferAttribute(P, I ? I.getX(i) : i).applyMatrix4(m.matrixWorld);
    b.fromBufferAttribute(P, I ? I.getX(i + 1) : i + 1).applyMatrix4(m.matrixWorld);
    c.fromBufferAttribute(P, I ? I.getX(i + 2) : i + 2).applyMatrix4(m.matrixWorld);
    v += a.dot(b.cross(c)) / 6;
  }
  const s = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3()), boxV = s.x * s.y * s.z;
  return Math.abs(v) > boxV * 0.02 && Math.abs(v) <= boxV * 1.01 ? Math.abs(v) : boxV / 3;
}

const fmtKg = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} t` : m >= 10 ? `${Math.round(m)} kg` : `${m.toFixed(1)} kg`);
