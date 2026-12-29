// Walk mode physics: the walk bar's Grab (4). Press the mouse button on a thing to take it, move while holding to carry
// it (whatever it weighs: the point you took follows the crosshair at the distance you took it), let go to drop it —
// or throw it, by moving as you let go. It hangs from that point, by a ball joint to your hand, with gravity on: taken
// by a corner it swings round and hangs down below it; taken at its centre of mass it stays as it is. From then on it is loose, a real rigid body (Rapier, loaded the first time you grab) that
// falls, tips over, rolls and stacks on the floor, the ground and other loose things. You push loose things by
// walking into them, by weight: you weigh what a person of your eye height weighs (BMI 22), a thing what its volume of
// one material weighs (Settings key walkDensity, all the same for now). A light chair moves and tips, a heavy
// cupboard stops you like a wall. The walking collision leaves loose things out (they are elsewhere now: its
// userData.skip) and the floor around them is copied into Rapier from it. Leaving walk mode puts everything back
// where it was; nothing of this is saved or in the undo history.
// Material behaviour (behave.js): Solid things can't be taken or moved; the Gun (gun.js) shatters Breakable faces
// into loose pieces (impacts.js, simulated here), dents Bendable ones, knocks other things loose; a Bendable thing
// that lands hard bends where it hit.
import * as THREE from 'three';
import { settings } from './settings.js';
import { objectForFace, firstHit, patchCollider } from './physics.js';
import { runBusy } from './busy.js';
import { behaviourOfMesh, hasSolid, isDetachable } from './behave.js';
import { bodyBreaks, bodyPower, heldHit, heldImpact, heldNewContact, runBreak, runInto } from './bodyhit.js';
import { Impacts } from './impacts.js';
import { Islands } from './islands.js';
import { PieceBatches } from './piecebatch.js';
import { calmOn, calmWorld, calmBefore, calmAfter, calmSettle, calmTangles, calmHooks, calmForget, calmFreeze, calmThaw, calmFrozen, calmFrozenCount } from './calmphys.js';
import { piecesAtOnce, piecesTouch, piecesCcd, stepHz, solverPasses, touchEvery, hullPoints } from './physquality.js';

const G = 9.81;              // m/s²
const STEP_ON = 0.15;        // m (× person size): you step onto loose things lower than this
const MAX_PARTS = 48;        // more meshes than this in one thing: one hull for all of it
const _box = new THREE.Box3();
const STATIC_CELL = 1;       // m (× person size): the floor is copied into Rapier in cells this big (walkphys updateStatic)
const MAX_CELL = 40_000;     // triangles of one cell at most
const STATIC_MARGIN = 0.5;   // m (× person size): the cells around each loose thing reach this far beyond its size
const STATIC_BUDGET = 8;     // ms a frame for building cells (at least one): a burst spreads over a few frames
const SLOW_STEP = 12;        // ms: a Rapier step slower than this — the next frames take one step each (less exact, no pile-up)
const GRIP = 0.9;            // the most you push with: GRIP × your weight (what your shoes hold on the floor)
const REACH = 5;             // m (× person size): the farthest you can grab
const CARRY = 15;            // 1/s: how fast a carried thing catches up with where you hold it
const THROW = 12;            // m/s: the fastest throw
const SWING = 2.5;           // 1/s: how fast a carried thing's swinging dies down
const KNOCK_MAX = 3;         // m (× person size): the Gun knocks loose only things smaller than this
const PIECE_GROUPS = 0x0004fffb; // pieces: in group 3, touching everything but each other (a heap of them: no pairs to work out)
const FLOOR_QUIET = 0.25;     // s: the walking collision built again when the breaking pauses this long…
const FLOOR_EVERY = 1;        // s: …or this long after it started at the latest
const BEND_AT = 4;           // m/s: a Bendable thing that stops faster than this bends where it hit
const GROUND_HALF = 50;        // m: half the ground plate's thickness (very hard: nothing passes through)
/** s: shattered pieces (and Gun balls after their first hit: gun.js) are removed this long after — Settings → Walk. */
export const pieceLife = () => Math.min(10, Math.max(0.1, +settings.pieceLife || 0.5));
/** s: they shrink away in the last this much of it. */
export const pieceFade = () => Math.min(0.2, pieceLife() * 0.4);
const HIT_BREAK_AT = 2.5;     // m/s: a loose thing that stops faster than this shatters the Breakable things it hit
const CRUSH_KG = 150;         // kg (× person size³): a thing this heavy resting on a Breakable thing crushes it, bit by bit
const CRUSH_EVERY = 0.3;
const CRUSH_AT = [-0.49, 0, 0.49].flatMap((x) => [-0.49, 0, 0.49].map((z) => [x, z])); // where under it (shares of its width)      // s: how often it breaks away what is under it
const HIT_BEND_AT = 2;
const UNIT_GROW = 2.5;        // a Detachable part takes its group along when the group is at most this × its size        // m/s: a loose thing that stops faster than this dents the Bendable things it hit
const HIT_DENT_MIN = 0.07, HIT_DENT_MAX = 0.4, HIT_R_MIN = 0.22, HIT_R_MAX = 1.2; // m (× person size): a thing's dent — always more than a Gun ball's (0.05 deep, 0.16 wide)
const HIT_DETACH_AT = 1.5;    // m/s: a loose thing that stops faster than this knocks off the Detachable parts it hit
const CHAIN = 2;              // Calm physics: things this many knocks away from you (a part knocked off by a part you knocked off) hit nothing more loose
const DETACH_GRACE = 0.3;     // s: a part just come off loses nothing more yet (pushed out of what its parent hit, it jolts — not a hit)
const DETACH_AT = 3;         // m/s: Detachable parts come off a thing that stops faster than this
const BREAK_AT = 3;          // m/s: a Breakable thing that stops faster than this shatters where it hit (all of it from 3 × this: a fall of ~4 m)
const _ray = new THREE.Ray(), _m = new THREE.Matrix4(), _t = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _sc = new THREE.Vector3(), _down = new THREE.Vector3(0, -1, 0);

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
    this.cells = null;  // the floor copied into Rapier: "i,j,k" → { col, box } (updateStatic)
    this.staticKey = null;
    this.skip = new Set(); // the meshes of loose things (left out of the walking collision)
    this.held = null;      // { b, local (the grabbed point, in the body), dist, pos (null: the crosshair) }
    this.pieces = [];      // shattered faces: { mesh, rb }
    this.pieceSet = new Set(); // their rigid bodies' handles (you walk through them)
    this.impacts = new Impacts(app);
    this.islands = new Islands(app); // Detachable meshes in pieces while walking (islands.js)
    this.bind();
  }

  /** Grab (4) in walk mode: press takes, move carries, release drops (capture phase on the canvas, like Paint). */
  bind() {
    const app = this.app, cv = app.viewer.renderer.domElement;
    cv.addEventListener('pointerdown', (e) => {
      if (app.mode.orbit || !app.walkGrab || app.tool || this.held) return;
      if (e.pointerType === 'mouse' && (e.button !== 0 || !app.input.locked)) return; // a free mouse: the click captures it first
      const pos = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY };
      const hit = app.pick(pos, { select: false });
      if (!hit?.object) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (pos) { try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic */ } }
      this.grab(app.grabTarget(hit.object, e.metaKey || e.ctrlKey), hit, pos, e.pointerId);
    }, true);
    window.addEventListener('pointermove', (e) => { const h = this.held; if (h && h.pos && e.pointerId === h.id) h.pos = { x: e.clientX, y: e.clientY }; }, true);
    const up = (e) => { if (this.held && (e.pointerId === this.held.id || e.type === 'blur')) this.release(); };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
  }

  get active() { return this.bodies.length > 0 || this.pieces.length > 0; }

  /** Load Rapier (the progress card the first time); false when cancelled or the walk ended. */
  async ready() {
    if (R) { this.ensureWorld(); return true; }
    const ok = await runBusy(this.app, async () => { await rapier(); return true; }, 'Loading physics…');
    if (!ok || this.app.mode.orbit) return false;
    this.ensureWorld();
    return true;
  }

  /** The loose thing (or shattered piece) a mesh belongs to: { b } or { piece }, or null. */
  looseOf(mesh) {
    const pc = this.pieces.find((x) => x.mesh === mesh);
    if (pc) return { piece: pc };
    const b = this.bodyOf(mesh);
    return b ? { b } : null;
  }

  /**
   * The loose thing that holds obj: the nearest one up its tree, not gone — a part that came off a loose thing stays
   * its child in the tree; the first one containing it was the parent (or, all of it come off, the gone root).
   */
  bodyOf(obj) {
    for (let o = obj; o; o = o.parent) { const x = this.bodies.find((y) => y.obj === o && !y.gone); if (x) return x; }
    return null;
  }

  /** Push a rigid body with impulse J (N·s, a Vector3) at world point p. */
  impulse(rb, J, p) { this.thawRb(rb); rb.applyImpulseAtPoint({ x: J.x, y: J.y, z: J.z }, { x: p.x, y: p.y, z: p.z }, true); }

  /** Calm physics froze b (calmFreeze): it moves again — and so do the frozen things lying on it (they would hang in the air), not those beside it (a whole pile would start hopping again). */
  thaw(b) {
    if (!b || !calmFrozen(b.rb)) return;
    const todo = [b];
    calmThaw(b.rb);
    while (todo.length) {
      const x = todo.pop(), bx = new THREE.Box3().setFromObject(x.obj), gap = 0.05 * (this.app.personScale || 1);
      for (const y of this.bodies) {
        if (y.gone || !calmFrozen(y.rb)) continue;
        const by = new THREE.Box3().setFromObject(y.obj);
        if (by.min.y < bx.min.y + 0.25 * (bx.max.y - bx.min.y)) continue; // (not above it)
        if (by.min.y > bx.max.y + gap || by.max.x < bx.min.x - gap || by.min.x > bx.max.x + gap || by.max.z < bx.min.z - gap || by.min.z > bx.max.z + gap) continue; // (not touching it)
        calmThaw(y.rb); todo.push(y);
      }
    }
  }

  /** thaw, by rigid body. */
  thawRb(rb) { if (calmFrozen(rb)) this.thaw(this.bodies.find((x) => x.rb === rb)); }

  /**
   * A Detachable part m comes off loose thing b: a body of its own (moving as b moved at that point), and b's shape
   * without it. Returns m's body.
   */
  detach(m, b) {
    if (m === b.obj) { this.thaw(b); return b; }
    const own = this.bodies.find((x) => x.obj === m);
    if (own) return own;
    return this.detachAll([m], b)[0] || b;
  }

  /**
   * Parts ms come off loose thing b together: b's own shapes are built again once for all of them (one by one, a
   * car losing its 176 Breakable parts at its first hit built its hulls 176 times over: a freeze of seconds).
   * Returns the new loose things.
   */
  detachAll(ms, b) {
    this.thaw(b); // (a part comes off it: it moves again)
    const list = ms.filter((m) => m !== b.obj && !this.bodies.some((x) => x.obj === m));
    if (!list.length) return [];
    b.detached ||= new Set();
    for (const m of list) b.detached.add(m);
    const rb = b.rb, t = rb.translation(), r = rb.rotation();
    for (let i = rb.numColliders() - 1; i >= 0; i--) this.world.removeCollider(rb.collider(i), false);
    const toLocal = new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion(r.x, r.y, r.z, r.w), _one).invert();
    b.obj.updateWorldMatrix(true, true);
    const off = [...b.detached];
    let left = false; // (anything of its own left? else it goes: an empty box would stay)
    b.obj.traverse((x) => { if (!left && x.isMesh && !x.userData.lookPart && !off.some((d) => isInside(x, d))) left = true; });
    if (left) b.mass = this.addShapes(b.obj, rb, toLocal, new THREE.Box3().setFromObject(b.obj), b.detached);
    else { b.gone = true; rb.setEnabled(false); }
    b.bendable = null; // (what it has changed)
    const v = rb.linvel(), w = rb.angvel(), out = [];
    this.batch = true;
    for (const m of list) {
      let nb = null;
      try { nb = this.loosen(m); } catch (e) { console.warn(e); }
      if (!nb) continue;
      nb.gen = (b.gen || 0) + 1;
      const c = nb.rb.translation();
      const d = new THREE.Vector3(c.x - t.x, c.y - t.y, c.z - t.z), sv = new THREE.Vector3(w.x, w.y, w.z).cross(d); // (its speed there: v + ω × r)
      nb.rb.setLinvel({ x: v.x + sv.x, y: v.y + sv.y, z: v.z + sv.z }, true);
      nb.rb.setAngvel(w, true);
      nb.vel = b.vel;
      out.push(nb);
    }
    this.batch = false;
    this.updateStatic(); // (the floor around them, copied once for all)
    return out;
  }

  /**
   * The Gun hit obj (an ordinary thing, not loose yet) at point p with impulse J: it comes loose and flies — unless
   * it is too big, Solid, has loose things inside, or you stand on it.
   */
  async knock(obj, p, J, force = false, gen = 0) {
    const app = this.app;
    if (!obj || hasSolid(obj) || this.bodies.some((x) => isInside(x.obj, obj) || isInside(obj, x.obj))) return false;
    const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
    if (!force && Math.max(size.x, size.y, size.z) > KNOCK_MAX * (app.personScale || 1)) return false; // (a Detachable part: whatever its size)
    const under = this.underPlayer();
    if (under && (under === obj || isInside(under, obj))) return false;
    if (!(await this.ready())) return false;
    if (this.bodies.some((x) => isInside(obj, x.obj))) return false; // (loosened meanwhile)
    const b = this.loosen(obj);
    if (!b) return false;
    b.gen = gen;
    this.impulse(b.rb, typeof J === 'function' ? J(b) : J, p); // (J(b): by what it weighs)
    return true;
  }

  /** The Detachable parts still in place (not loose, not inside a loose thing) — kept until something changes. */
  fixedDetachables() {
    if (!this.detList) {
      this.detList = [];
      for (const e of this.app.models.entries) e.inner?.traverse((m) => { if (m.isMesh && !m.userData.lookPart && !m.userData.splitIslands && m.visible !== false && isDetachable(m)) this.detList.push(m); });
    }
    if (!this.detList.length) return this.detList;
    const key = `${this.bodies.length}|${this.knocking?.size || 0}`; // (what is in place changes only when bodies come or go)
    if (this.detKey !== key || this.detFree?.src !== this.detList) {
      this.detFree = this.detList.filter((m) => !this.bodies.some((x) => isInside(m, x.obj)) && !this.knocking?.has(m));
      this.detFree.src = this.detList; this.detKey = key;
    }
    return this.detFree;
  }

  /**
   * How deep and wide a thing of mass kg and size m dents what it hits, stopping at dv m/s: deeper the harder and
   * heavier (a 2 kg thing at 4 m/s: ~0.1 m), as wide as half of it — always more than a Gun ball.
   */
  hitDent(mass, size, dv) {
    // Settings → Walk → Physics → Hit impact (×): depth × it, width × its square root (Gun impact is separate)
    const P = THREE.MathUtils.clamp(settings.hitPower ?? 1, 0.1, 20), w = Math.sqrt(P);
    const s = this.app.personScale || 1;
    const depth = THREE.MathUtils.clamp(0.1 * s * (dv / 4) * Math.cbrt(Math.max(0.05, mass) / 2) * P, HIT_DENT_MIN * s * P, HIT_DENT_MAX * s * P);
    const r = THREE.MathUtils.clamp(size * 0.5 * w, HIT_R_MIN * s * w, HIT_R_MAX * s * w);
    return { depth: Math.min(depth, r * 0.8), r, w };
  }

  /** Every Bendable mesh of the open models (loose or not) — kept until something changes. */
  bendables() {
    if (!this.bendList) {
      this.bendList = [];
      for (const e of this.app.models.entries) e.inner?.traverse((m) => { if (m.isMesh && !m.userData.lookPart && !m.userData.splitIslands && m.visible !== false && behaviourOfMesh(m) === 'bendable') this.bendList.push(m); });
    }
    return this.bendList;
  }

  /**
   * Loose thing b stopped hard: the Bendable things it ran into (not its own parts) are dented where it hit them,
   * pushed in the way it was going — deeper and wider than a Gun ball's dent (hitDent).
   */
  hitBendables(b, was, dv) {
    const list = this.bendables().filter((m) => !isInside(m, b.obj));
    if (!list.length) return;
    const s = this.app.personScale || 1, box = new THREE.Box3().setFromObject(b.obj).expandByScalar(0.03 * s);
    const c = box.getCenter(new THREE.Vector3()), dir = new THREE.Vector3(was.x, was.y, was.z).normalize();
    const { depth, r } = this.hitDent(b.mass, b.size, dv);
    let fixed = null; // (the fixed ones it dented)
    for (const m of list) {
      const mb = new THREE.Box3().setFromObject(m);
      if (!mb.intersectsBox(box)) continue;
      let hit = null;
      for (const d of [dir, mb.getCenter(new THREE.Vector3()).sub(c).normalize()]) {
        if (!d.lengthSq()) continue;
        hit = new THREE.Raycaster(c, d, 0, b.size * 0.75 + 0.1 * s).intersectObject(m, false)[0];
        if (hit) break;
      }
      if (!hit) continue;
      this.impacts.dent(m, hit.point, dir, depth, r);
      if (!this.bodies.some((x) => isInside(m, x.obj))) (fixed ||= []).push(m);
    }
    if (fixed) for (const m of fixed) this.floorChanged(m); // (you walk on the dented shape)
  }

  /** Every Breakable mesh of the open models (loose or not) — kept until something changes. */
  breakables() {
    if (!this.breakList) {
      this.breakList = [];
      for (const e of this.app.models.entries) e.inner?.traverse((m) => { if (m.isMesh && !m.userData.lookPart && !m.userData.splitIslands && m.visible !== false && behaviourOfMesh(m) === 'breakable') this.breakList.push(m); });
    }
    return this.breakList;
  }

  /** Shatter Breakable mesh m around hit (a raycast hit on it), radius r, pieces flying with v; the walking floor follows. */
  breakAt(m, hit, r, v) {
    if (!hit || hit.faceIndex == null || !m.geometry?.index?.count) return false;
    const pieces = this.impacts.shatter(m, hit.faceIndex, hit.point, r);
    if (!pieces.length) return false;
    this.addPieces(pieces, v, this.app.viewer.scene);
    if (!this.bodies.some((x) => isInside(m, x.obj))) this.floorChanged(m); // (a fixed one: you walk on what is left)
    return true;
  }

  /**
   * Loose thing b stopped hard: the Breakable things it ran into (not its own parts) shatter where it hit them — a
   * patch as wide as half of it, wider the harder (from 3 × HIT_BREAK_AT: as wide as it).
   */
  hitBreakables(b, was, dv) {
    const list = this.breakables().filter((m) => !isInside(m, b.obj) && !isDetachable(m)); // (Breakable + Detachable: comes off first — hitDetachables — and breaks at its own next hit)
    if (!list.length) return;
    const s = this.app.personScale || 1, box = new THREE.Box3().setFromObject(b.obj).expandByScalar(0.03 * s);
    const c = box.getCenter(new THREE.Vector3()), dir = new THREE.Vector3(was.x, was.y, was.z).normalize();
    const r = THREE.MathUtils.clamp(b.size * (dv >= HIT_BREAK_AT * 3 ? 0.8 : 0.4) * Math.sqrt(dv / HIT_BREAK_AT), 0.15 * s, 3 * s);
    const splash = dir.clone().multiplyScalar(Math.min(dv, 8) * 0.5);
    for (const m of list) {
      const mb = new THREE.Box3().setFromObject(m);
      if (!mb.intersectsBox(box)) continue;
      let hit = null;
      for (const d of [dir, mb.getCenter(new THREE.Vector3()).sub(c).normalize()]) {
        if (!d.lengthSq()) continue;
        hit = new THREE.Raycaster(c, d, 0, b.size * 0.75 + 0.1 * s).intersectObject(m, false)[0];
        if (hit) break;
      }
      if (hit) this.breakAt(m, hit, r, splash);
    }
  }

  /**
   * Heavy loose things resting on Breakable things crush them: every CRUSH_EVERY s, what is under one (the faces its
   * bottom touches) breaks away, and it sinks into the hole.
   */
  crush(dt) {
    const s = this.app.personScale || 1, heavy = CRUSH_KG * s * s * s;
    const cand = this.bodies.filter((b) => !b.gone && b.mass >= heavy && this.held?.b !== b);
    if (!cand.length) return;
    const list = this.breakables();
    if (!list.length) return;
    for (const b of cand) {
      if ((b.crushT = (b.crushT || 0) + dt) < CRUSH_EVERY) continue;
      b.crushT = 0;
      const v = b.rb.linvel();
      if (Math.hypot(v.x, v.y, v.z) > 2) continue; // (moving: hits do that)
      const mine = list.filter((m) => !isInside(m, b.obj));
      if (!mine.length) continue;
      // the faces its bottom touches (a thin box at its bottom, a little wider and lower): they break away
      const box = new THREE.Box3().setFromObject(b.obj), sz = box.getSize(new THREE.Vector3());
      const foot = new THREE.Box3(new THREE.Vector3(box.min.x - 0.03 * s, box.min.y - 0.06 * s, box.min.z - 0.03 * s), new THREE.Vector3(box.max.x + 0.03 * s, box.min.y + Math.min(0.15 * s, sz.y * 0.2), box.max.z + 0.03 * s));
      let broke = false;
      for (const m of mine) {
        if (!m.geometry?.index?.count || !new THREE.Box3().setFromObject(m).intersectsBox(foot)) continue;
        const pieces = this.impacts.shatter(m, -1, foot.getCenter(new THREE.Vector3()), 0, foot);
        if (!pieces.length) continue;
        this.addPieces(pieces, new THREE.Vector3(0, -1, 0), this.app.viewer.scene);
        if (!this.bodies.some((x) => isInside(m, x.obj))) this.floorChanged(m);
        broke = true;
      }
      if (broke) b.rb.wakeUp(); // (it sinks into what broke)
    }
  }

  /**
   * What comes off when Detachable part m does: m with its children, and with its siblings too — its whole group —
   * when that group is a part of the model (not the model itself, not much bigger than m: at most UNIT_GROW × its
   * size, so a window doesn't take the car's body along; no Solid in it, not your floor). A walk-mode piece of a
   * split mesh (islands.js): just itself.
   */
  unit(m) {
    if (!m || m.userData.island) return m;
    const whole = this.wholeOf(m); // (the whole object, when all of it is Detachable)
    if (whole !== m) return whole;
    const g = m.parent, e = this.app.models.entryOf(m), own = this.bodyOf(m);
    if (own && (own.obj === m || !g || !isInside(g, own.obj))) return m; // (loose: not past the loose thing that holds it)
    if (g && this.bodies.some((x) => x.gone && x.obj === g)) return m; // (its group came apart already)
    if (!g || !e || g === e.inner || g === e.orient || g === e.wrapper || g.userData.splitIslands || hasSolid(g)) return m;
    const size = (o) => { const v = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()); return Math.max(v.x, v.y, v.z); };
    if (size(g) > UNIT_GROW * Math.max(size(m), 1e-6)) return m;
    const under = this.underPlayer();
    if (under && (under === g || isInside(under, g))) return m;
    return g;
  }

  /**
   * At a hard hit, every Breakable mesh in loose thing b — however deep in its tree — comes off as a thing of its own
   * (glass, lamps: they don't wait for their level); each one inside another comes off that one. How many came off.
   */
  breakablesOff(b) {
    const off = (x, o) => o.detached && [...o.detached].some((d) => isInside(x, d));
    const list = [];
    b.obj.traverse((m) => { if (m !== b.obj && m.isMesh && !m.userData.lookPart && behaviourOfMesh(m) === 'breakable' && hasTris(m) && !off(m, b)) list.push(m); });
    const jit = () => (Math.random() - 0.5) * 2;
    const inList = new Set(list), byOwner = new Map();
    for (const m of list) {
      let up = false; // (inside another one that comes off: it goes with that one)
      for (let o = m.parent; o && !up; o = o.parent) up = inList.has(o);
      if (up) continue;
      let owner = null; // the loose thing that holds it now: its nearest ancestor that is one
      for (let o = m.parent; o && !owner; o = o.parent) owner = this.bodies.find((x) => x.obj === o && !x.gone) || null;
      if (!owner || off(m, owner)) continue;
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(m);
    }
    let n = 0;
    for (const [owner, ms] of byOwner) for (const nb of this.detachAll(ms, owner)) { // (all of one owner's at once)
      { const km = nb.rb.mass(); nb.rb.applyImpulse({ x: jit() * km, y: Math.abs(jit()) * km, z: jit() * km }, true); } // (they jump off a little)
      nb.vel = null; // (its own next hit breaks it, not this one)
      n++;
    }
    return n;
  }

  /**
   * What comes off loose thing b at a hard hit: the next level of its tree — the children of its root (through groups
   * with one child), each with all under it, that have a Detachable mesh in them. Each, loose then, loses its own
   * next level at its next hard hit, down to single meshes.
   */
  nextLevel(b) {
    const off = (x) => b.detached && [...b.detached].some((d) => isInside(x, d));
    const meshy = (c) => { let y = false; c.traverse((q) => { if (!y && q.isMesh && !q.userData.lookPart && hasTris(q) && !off(q)) y = true; }); return y; };
    const det = (c) => { let y = false; c.traverse((q) => { if (!y && isDetachable(q) && !q.userData.lookPart && hasTris(q) && !off(q)) y = true; }); return y; };
    const kids = (o) => o.children.filter((c) => !c.userData.lookPart && !off(c) && meshy(c));
    let root = b.obj;
    for (let k = kids(root); !root.isMesh && k.length === 1; k = kids(root)) root = k[0]; // (wrapper groups)
    return kids(root).filter(det);
  }

  /**
   * The largest group around Detachable mesh m that is all Detachable — up to the object's root (a top layer of its
   * file, as the Layers list shows it): hit anywhere, a Detachable object comes loose whole, and comes apart level
   * by level as it hits things. Not past Solid things, split islands, what you stand on, or a loose part already
   * out of it. m itself when its group has other things in it.
   */
  wholeOf(m) {
    const e = this.app.models.entryOf(m);
    if (!e) return m;
    const meshy = (c) => { let y = false; c.traverse((q) => { if (!y && q.isMesh && !q.userData.lookPart) y = true; }); return y; };
    let top = e.inner; // (the file's own top: through groups with one child)
    for (let k = top.children.filter(meshy); k.length === 1 && !k[0].isMesh; k = top.children.filter(meshy)) top = k[0];
    const allDet = (g) => { let ok = true; g.traverse((q) => { if (ok && q.isMesh && !q.userData.lookPart && !isDetachable(q)) ok = false; }); return ok; };
    const under = this.underPlayer();
    let u = m;
    for (let g = m.parent; g && g !== top && isInside(g, top); g = g.parent) {
      if (g === e.orient || g === e.wrapper || g.userData.splitIslands || hasSolid(g) || !allDet(g)) break;
      if ((under && isInside(under, g)) || this.bodies.some((x) => isInside(x.obj, g))) break;
      u = g;
    }
    return u;
  }

  /** A loose thing's first hard hit (hit by something, or knocked loose hard): its Breakable parts and its next level come off now. */
  firstHit(b) {
    if (!b || b.gone) return;
    this.breakablesOff(b);
    if (b.gone) return;
    const jit = () => (Math.random() - 0.5) * 2;
    for (const nb of this.detachAll(this.nextLevel(b), b)) { // (the whole level at once)
      { const km = nb.rb.mass(); nb.rb.applyImpulse({ x: jit() * km, y: Math.abs(jit()) * km, z: jit() * km }, true); } // (they jump off a little)
      nb.vel = null;
    }
    b.bendable = null;
  }

  /** Knock Detachable part m off where it is (a hit from a loose thing or from you): at p, velocity v (m/s) given to it. */
  detachHit(m, p, v, gen = 0, hard = false) { // (gen: how many knocks away from you — Calm physics stops the chain; hard: a hard hit — it comes apart a level now)
    m = this.unit(m); // (with its group)
    (this.knocking ||= new Set()).add(m);
    this.knock(m, p, (b) => v.clone().multiplyScalar(b.mass), true, gen)
      .then((ok) => { if (ok && hard) this.firstHit(this.bodies.find((x) => x.obj === m)); })
      .finally(() => this.knocking.delete(m));
  }

  /**
   * Loose thing b stopped hard (velocity was → now): the Detachable parts in place that it ran into come off —
   * the ones its box touches, pushed on the way it was going.
   */
  hitDetachables(b, was, dv) {
    const list = this.fixedDetachables();
    if (!list.length) return;
    const s = this.app.personScale || 1, box = new THREE.Box3().setFromObject(b.obj).expandByScalar(0.03 * s);
    const v = new THREE.Vector3(was.x, was.y, was.z).multiplyScalar(Math.min(1, 0.4 * dv / Math.hypot(was.x, was.y, was.z)) * 0.6);
    for (const m of list) {
      const mb = new THREE.Box3().setFromObject(m);
      if (!mb.intersectsBox(box)) continue;
      // touching for real: a ray from the body's centre the way it went, or toward the part, meets it close
      const c = box.getCenter(new THREE.Vector3()), dirs = [v.clone().normalize(), mb.getCenter(new THREE.Vector3()).sub(c).normalize()];
      const reach = b.size * 0.75 + 0.1 * s;
      let hit = null;
      for (const d of dirs) { if (!d.lengthSq()) continue; hit = new THREE.Raycaster(c, d, 0, reach).intersectObject(m, false)[0]; if (hit) break; }
      if (!hit) { const both = mb.clone().intersect(box); if (both.isEmpty()) continue; hit = { point: both.getCenter(new THREE.Vector3()) }; }
      this.detachHit(m, hit.point, v, (b.gen || 0) + 1, dv >= DETACH_AT);
    }
  }

  /**
   * You walked into a Detachable part that is in place (the move you wanted, this frame: want): it comes off and
   * is pushed the way you went, at your speed. Rays at knee, waist and chest height, a hand's width past you.
   */
  touches(player, want, dt, run = false) { // (run: Shift held while walking)
    if (!want || dt <= 0 || !bodyPower()) return; // (Body impact 0: your body knocks nothing off)
    // every 3rd frame, with the move of the 3 (cheaper; still within a hand's width at walking speed)
    const acc = (this.touchAcc ||= { x: 0, z: 0, dt: 0, n: 0 });
    acc.x += want.x; acc.z += want.z; acc.dt += dt;
    if (++acc.n < touchEvery()) return; // (Physics quality)
    want = { x: acc.x, z: acc.z }; dt = acc.dt;
    acc.x = acc.z = acc.dt = acc.n = 0;
    const h = Math.hypot(want.x, want.z);
    if (h < 1e-5) return;
    const list = this.fixedDetachables();
    const s = this.app.personScale || 1, dir = new THREE.Vector3(want.x / h, 0, want.z / h), speed = Math.max(1, h / dt);
    if (!list.length) { if (run) runBreak(this, player, dir, speed); return; }
    const rc = new THREE.Raycaster();
    rc.far = player.radius + 0.12 * s;
    for (const k of [0.25, 0.55, 0.85]) {
      rc.set(new THREE.Vector3(player.feet.x, player.feet.y + player.height * k, player.feet.z), dir);
      const hit = rc.intersectObjects(list, false)[0];
      if (hit) { this.detachHit(hit.object, hit.point, dir.clone().multiplyScalar(Math.min(speed, (run ? 7 : 4) * s) * bodyPower()), 0, run && bodyBreaks()); return; } // (running: a hard hit — it comes apart a level)
    }
    if (run) runBreak(this, player, dir, speed); // running into a Breakable part: it shatters (bodyhit.js)
  }

  /** Shattered faces (impacts.js pieces) become loose pieces flying off with velocity v (m/s). */
  addPieces(list, v, scene) {
    if (!this.pieceGroup) { this.pieceGroup = new THREE.Group(); this.pieceGroup.name = 'Shattered pieces'; }
    if (!this.pieceGroup.parent) scene.add(this.pieceGroup);
    this.pieceDraw ||= new PieceBatches(this.pieceGroup); // (one draw call per material)
    const density = settings.walkDensity || 500;
    for (const p of list) {
      const t = Math.min(0.03, Math.max(0.003, Math.sqrt(p.area) * 0.05)), n = p.normal, P = p.points, hull = new Float32Array(P.length * 2);
      for (let i = 0; i < P.length; i += 3) {
        hull.set([P[i] + n.x * t / 2, P[i + 1] + n.y * t / 2, P[i + 2] + n.z * t / 2], i * 2);
        hull.set([P[i] - n.x * t / 2, P[i + 1] - n.y * t / 2, P[i + 2] - n.z * t / 2], i * 2 + 3);
      }
      const rb = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(p.centre.x, p.centre.y, p.centre.z).setCcdEnabled(piecesCcd()).setLinearDamping(0.1).setAngularDamping(0.3)); // (CCD only near Realistic: small and short-lived; the ground plate is thick)
      const ball = () => R.ColliderDesc.ball(Math.max(0.01, Math.sqrt(p.area) / 2));
      const make = (d) => this.world.createCollider(d.setMass(Math.max(0.005, p.area * t * density)).setFriction(0.6).setRestitution(0.15).setCollisionGroups(piecesTouch() ? 0xffffffff : PIECE_GROUPS), rb);
      try { make(R.ColliderDesc.convexHull(hull) || ball()); } catch { make(ball()); } // (a hull Rapier can't build throws only here)
      const k = 0.15 + Math.random() * 0.25, jit = () => (Math.random() - 0.5) * 1.5;
      rb.setLinvel({ x: v.x * k + jit(), y: v.y * k + jit() + 0.5, z: v.z * k + jit() }, true);
      rb.setAngvel({ x: jit() * 6, y: jit() * 6, z: jit() * 6 }, true);
      const mesh = new THREE.Mesh(p.geometry, p.material); // (not drawn: the Gun aims at it — drawn in a batch, piecebatch.js)
      mesh.matrixAutoUpdate = false;
      mesh.position.copy(p.centre); mesh.updateMatrix(); mesh.matrixWorld.copy(mesh.matrix);
      Object.assign(mesh.userData, { shard: true, noCollide: true });
      const draw = this.pieceDraw.add(p.geometry, p.material);
      draw.set(mesh.matrix);
      this.pieces.push({ mesh, draw, rb, born: performance.now() });
      this.pieceSet.add(rb.handle);
    }
    while (this.pieces.length > piecesAtOnce()) this.dropPiece(this.pieces[0]);
    // (the floor around them: updateStatic copies more when they fly out of what it has)
  }

  /**
   * A fixed thing broke or dented: the walking collision is built again (the whole scene's: costly) once the breaking
   * pauses for FLOOR_QUIET s — a burst of hits is one build — but at least every FLOOR_EVERY s while it goes on
   * (something crushing its way down needs the hole).
   */
  floorChanged(m = null) {
    (this.floorMeshes ||= new Set()).add(m); // (null: unknown — built again)
    const now = performance.now();
    this.floorSince ??= now;
    clearTimeout(this.floorTimer);
    const wait = Math.max(0, Math.min(FLOOR_QUIET * 1000, this.floorSince + FLOOR_EVERY * 1000 - now));
    this.floorTimer = setTimeout(() => {
      this.floorTimer = null; this.floorSince = null;
      const ms = [...this.floorMeshes]; this.floorMeshes.clear();
      const im = this.impacts, ok = !ms.includes(null) && patchCollider(this.app.collider, ms, im.lost, im.moved);
      for (const m of ms) { im.lost?.delete(m); im.moved?.delete(m); }
      if (ok) { for (const m of ms) this.wakeNear(new THREE.Box3().setFromObject(m)); this.staticDirty = true; this.app.viewer.invalidate?.(); return; } // (patched in place: much cheaper)
      this.app.rebuildCollider?.(false);
    }, wait);
  }

  /** Take a piece away. */
  dropPiece(pc) {
    this.pieces.splice(this.pieces.indexOf(pc), 1);
    this.pieceSet.delete(pc.rb.handle);
    this.world?.removeRigidBody(pc.rb);
    pc.draw?.remove(); pc.mesh.geometry.dispose();
  }

  /** You (kg): a person whose eyes are at your eye height — height ≈ eye / 0.936, weight = 22 · height². */
  playerMass() {
    const h = this.app.eyeHeight / 0.936;
    return 22 * h * h;
  }

  /** Grab: take the thing (making it loose) at the point you pressed on; it follows you until release(). */
  async grab(obj, hit, pos, id) {
    const app = this.app;
    if (!obj) return;
    const reach = REACH * (app.personScale || 1);
    if (settings.grabReach !== false && hit.distance > reach) { app.toast(`Too far to reach — come closer (${reach.toFixed(reach < 10 ? 1 : 0)} m), or turn off Grab only within reach in walk Settings`, '', 2000); return; }
    const pending = (this.held = { b: null, id, pos, dist: hit.distance, point: hit.point.clone(), up: false });
    let b = this.bodyOf(obj);
    this.thaw(b);
    if (b && b.obj !== obj && isDetachable(obj)) b = this.detach(obj, b); // (obj: already its unit — main.js grabTarget) // a Detachable part of a loose thing: pulled off it
    if (!b && hasSolid(obj)) { this.held = null; app.toast(`${obj.name || 'It'} is Solid — it stays where it is (Material → Behaviour)`, '', 1800); return; }
    if (!b) {
      if (this.bodies.some((x) => isInside(x.obj, obj))) { this.held = null; app.toast('Something inside it is loose already — grab that', '', 1400); return; }
      const under = this.underPlayer();
      if (under && (under === obj || isInside(under, obj))) { this.held = null; app.toast('You are standing on it — step off first', '', 1600); return; }
      if (!R) { const ok = await runBusy(app, async () => { await rapier(); return true; }, 'Loading physics…'); if (!ok || app.mode.orbit) { this.held = null; return; } }
      b = this.loosen(obj);
      if (!b) { this.held = null; return; }
      app.toast(`${obj.name || 'It'} · ${fmtKg(b.mass)} (you: ${fmtKg(this.playerMass())}) — move to carry, let go to drop · back in place when you leave walk mode`, '', 2400);
    }
    if (this.held !== pending) return; // (a walk ended meanwhile)
    const t = b.rb.translation(), r = b.rb.rotation();
    pending.local = pending.point.clone().sub(_p.set(t.x, t.y, t.z)).applyQuaternion(_q.set(r.x, r.y, r.z, r.w).invert());
    pending.b = b;
    // your hand: a body moved by you, the thing hanging from it at the point you took (a ball joint)
    const p0 = pending.point;
    pending.hand = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(p0.x, p0.y, p0.z));
    pending.handAt = p0.clone();
    pending.joint = this.world.createImpulseJoint(R.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: pending.local.x, y: pending.local.y, z: pending.local.z }), pending.hand, b.rb, true);
    b.rb.setAngularDamping(2); b.rb.setLinearDamping(0.05); // (it settles hanging instead of swinging for ever)
    b.rb.wakeUp();
    if (pending.up) this.release(); // let go while physics was loading: just drop it
  }

  /** Let go of the carried thing: it falls (thrown with the speed it had, up to THROW). */
  release() {
    const h = this.held;
    if (!h) return;
    if (!h.b) { h.up = true; return; } // not taken yet (loading): drop it once it is
    this.held = null;
    const rb = h.b.rb;
    if (this.world) { if (h.joint) this.world.removeImpulseJoint(h.joint, true); if (h.hand) this.world.removeRigidBody(h.hand); }
    rb.setAngularDamping(calmOn() ? 0.8 : 0.2); rb.setLinearDamping(0.05); // (as loosen gives it)
    rb.wakeUp();
    const v = rb.linvel(), s = Math.hypot(v.x, v.y, v.z);
    if (s > THROW) rb.setLinvel({ x: v.x * THROW / s, y: v.y * THROW / s, z: v.z * THROW / s }, true);
  }

  /** The thing becomes a loose rigid body where it is (the walking collision leaves it out from now). */
  loosen(obj) {
    obj.updateWorldMatrix(true, true);
    const box0 = new THREE.Box3().setFromObject(obj);
    if (box0.isEmpty()) return null;
    this.ensureWorld();
    const meshes = [];
    let fresh = false; // (a part of a loose thing: its meshes were left out of the floor copy already)
    obj.traverse((m) => { if (m.isMesh) { meshes.push(m); if (!this.skip.has(m)) { fresh = true; this.skip.add(m); } } });
    this.markSkip();
    const c0 = box0.getCenter(new THREE.Vector3()), size = box0.getSize(new THREE.Vector3());
    const rb = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c0.x, c0.y, c0.z).setCcdEnabled(true).setLinearDamping(0.05).setAngularDamping(calmOn() ? 0.8 : 0.2)); // (Calm: spinning dies out)
    const mass = this.addShapes(obj, rb, new THREE.Matrix4().makeTranslation(-c0.x, -c0.y, -c0.z), box0);
    const b = {
      obj, meshes, rb, mass, size: Math.max(size.x, size.y, size.z),
      start: [obj.position.clone(), obj.quaternion.clone(), obj.scale.clone()],
      offset: new THREE.Matrix4().makeTranslation(-c0.x, -c0.y, -c0.z).multiply(obj.matrixWorld),
    };
    b.born = performance.now(); // (Calm physics: a soft start)
    this.bodies.push(b);
    if (fresh) { this.staticDirty = true; this.wakeNear(box0); } // copy the floor around it (without it); what lay on it falls — a part coming off a loose thing changes neither
    if (!this.batch) this.updateStatic(); // (detachAll: once, after all of them)
    return b;
  }

  /** The nearest loose thing on a raycaster's ray, where it is now (as main's pick gives it), or null. */
  pickLoose(rc) {
    if (!this.bodies.length) return null;
    const h = rc.intersectObjects(this.bodies.map((b) => b.obj), true).find((x) => x.object.isMesh && x.object.visible && !x.object.userData.lookPart);
    return h ? { point: h.point.clone(), object: h.object, distance: h.distance, normal: h.face?.normal?.clone().transformDirection(h.object.matrixWorld), face: h.face } : null;
  }

  /** Tell the walking collision (rebuilt now and then) what to leave out. */
  markSkip() { if (this.app.collider) this.app.collider.userData.skip = this.skip; }

  /** Where the carried point should be: on the ray from your eye through the crosshair (or the finger), at its distance. */
  holdTarget(h, out) {
    const cam = this.app.viewer.camera;
    if (h.pos) {
      const r = this.app.viewer.renderer.domElement.getBoundingClientRect();
      _ray.origin.setFromMatrixPosition(cam.matrixWorld);
      _ray.direction.set((h.pos.x - r.left) / r.width * 2 - 1, -(h.pos.y - r.top) / r.height * 2 + 1, 0.5).unproject(cam).sub(_ray.origin).normalize();
    } else { _ray.origin.setFromMatrixPosition(cam.matrixWorld); cam.getWorldDirection(_ray.direction); }
    return _ray.at(h.dist, out);
  }

  /** Carry: your hand moves toward where you hold (smoothly, at most 40 m/s); the thing hangs from it by the joint. */
  carry(dt) {
    const h = this.held;
    if (!h?.b || !h.hand) return;
    const want = this.holdTarget(h, new THREE.Vector3()).sub(h.handAt).multiplyScalar(Math.min(1, CARRY * dt));
    if (want.length() > 40 * dt) want.setLength(40 * dt);
    h.handAt.add(want);
    h.hand.setNextKinematicTranslation({ x: h.handAt.x, y: h.handAt.y, z: h.handAt.z });
    // the swing dies down: the thing's speed is pulled toward your hand's (carrying is not slowed, swinging is)
    const rb = h.b.rb, v = rb.linvel(), k = Math.min(1, SWING * dt);
    rb.setLinvel({ x: v.x + (want.x / dt - v.x) * k, y: v.y + (want.y / dt - v.y) * k, z: v.z + (want.z / dt - v.z) * k }, true);
  }

  /** Rapier's shapes for obj (convex hulls of its meshes, in the body's frame: toLocal from world; not the meshes in skip); returns its mass in kg. */
  addShapes(obj, rb, toLocal, box0, skip = null) {
    this.reweigh(); // (the ones loose already: at the density in use)
    const density = settings.walkDensity || 500;
    const parts = []; // [points (Float32Array, around c0), volume, box]
    const a = new THREE.Vector3();
    const meshes = [];
    obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart && m.geometry?.attributes?.position && !(skip && [...skip].some((x) => isInside(m, x)))) meshes.push(m); });
    const pointsOf = (list, max) => {
      let n = 0; for (const m of list) n += m.geometry.attributes.position.count;
      const stride = Math.max(1, Math.ceil(n / max)), out = [];
      for (const m of list) {
        const P = m.geometry.attributes.position;
        for (let i = 0; i < P.count; i += stride) { a.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld).applyMatrix4(toLocal); out.push(a.x, a.y, a.z); }
      }
      return new Float32Array(out);
    };
    const calm = calmOn();
    if (meshes.length && meshes.length <= MAX_PARTS) {
      for (const m of meshes) parts.push([pointsOf([m], hullPoints()), meshVolume(m), new THREE.Box3().setFromObject(m)]);
    } else {
      const vol = meshes.reduce((s, m) => s + meshVolume(m), 0);
      parts.push([meshes.length ? pointsOf(meshes, hullPoints() * 3) : new Float32Array(), vol, box0.clone()]);
    }
    const sum = parts.reduce((s, p) => s + p[1], 0); // (0: nothing left of it — a shattered part's empty mesh: the least weight, not a whole m³)
    const mass = Math.max(0.05, sum * density);
    for (const [pts, vol, box] of parts) {
      const bs = box.getSize(_p);
      let desc = pts.length >= 12 ? R.ColliderDesc.convexHull(pts) : null;
      if (!desc) { // flat or tiny: a thin box
        const s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()).applyMatrix4(toLocal);
        desc = R.ColliderDesc.cuboid(Math.max(s.x / 2, 0.01), Math.max(s.y / 2, 0.01), Math.max(s.z / 2, 0.01)).setTranslation(c.x, c.y, c.z);
      }
      const box2 = () => { const s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()).applyMatrix4(toLocal); return R.ColliderDesc.cuboid(Math.max(s.x / 2, 0.01), Math.max(s.y / 2, 0.01), Math.max(s.z / 2, 0.01)).setTranslation(c.x, c.y, c.z); };
      const pm = Math.max(0.01, sum ? mass * (vol / sum) : mass / parts.length);
      // Calm physics: an even inertia, at least a solid 8 cm piece's — a 1 cm screw or badge had a millionth of what it
      // should and a thousandth around one axis: numerically wild, it spun at full speed for ever
      const L = Math.max(Math.max(bs.x, bs.y, bs.z), 0.08 * (this.app.personScale || 1)), Iq = pm * L * L / 6;
      const com = box.getCenter(new THREE.Vector3()).applyMatrix4(toLocal);
      const put = (d) => this.world.createCollider((calm ? d.setMassProperties(pm, { x: com.x, y: com.y, z: com.z }, { x: Iq, y: Iq, z: Iq }, { x: 0, y: 0, z: 0, w: 1 }) : d.setMass(pm)).setFriction(0.7).setRestitution(0.05), rb);
      let col; try { col = put(desc); } catch { col = put(box2()); } // (a hull Rapier can't build throws only here: its box instead)
      const ps = this.app.personScale || 1, big = Math.max(bs.x, bs.y, bs.z);
      if (pts.length >= 12 && col.volume() < 1e-4 * big * big * big + 1e-12) { // flat (a panel, a decal plate): a hull with no thickness throws things about — a thin rounded border instead
        const round = Math.max(0.002 * ps, 0.02 * big);
        this.world.removeCollider(col, false);
        try { col = put(R.ColliderDesc.roundConvexHull(pts, round) || box2()); } catch { col = put(box2()); }
      }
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
    const app = this.app, c = settings.collisions ? app.collider : null, gy = app.physGroundY?.() ?? app.walkGroundY?.() ?? null;
    const s0 = app.personScale || 1, C = STATIC_CELL * s0, M = STATIC_MARGIN * s0;
    // the floor is copied in cells (a grid of C m), each its own Rapier collider, only the cells around the loose things
    // (and long-lived pieces): a thing moving on adds the cells it reaches, a break builds again only the cells it
    // touched — one copy of everything around them (200k triangles of a car) took half a second at every change
    const key = this.staticKey, rebuilt = !key || key[0] !== c || key[1] !== gy;
    const changed = rebuilt || this.staticDirty || key[2] !== c?.userData.patched;
    this.cells ||= new Map(); // "i,j,k" → { col, box }
    if (rebuilt) { // (another walking collision or ground: everything new, the ground plate too)
      for (const f of this.fixed) this.world.removeCollider(f, false);
      this.fixed = [];
      for (const cell of this.cells.values()) if (cell.col) this.world.removeCollider(cell.col, false);
      this.cells.clear();
      if (gy != null) this.fixed.push(this.world.createCollider(R.ColliderDesc.cuboid(1e4, GROUND_HALF, 1e4).setTranslation(0, gy - GROUND_HALF, 0).setFriction(0.8).setRestitution(0.1))); // the ground plate: 100 m thick, so nothing goes through however fast (and step() lifts back what still did)
    } else if (changed) { // a break / a part that came off: the cells where it happened go (built again below)
      const near = this.wakeAt;
      for (const [k, cell] of this.cells) {
        if (near && !near.some((bx) => bx.intersectsBox(cell.box))) continue;
        if (cell.col) this.world.removeCollider(cell.col, false);
        this.cells.delete(k);
      }
    }
    // the cells wanted: around each loose thing (its size and a margin), awake ones first; pieces (gone after ½ s) fall
    // onto the ground plate and these — only long-lived ones (pieceLife > 1 s) get cells of their own
    const want = new Map();
    const add = (t, h, first) => {
      const i0 = Math.floor((t.x - h) / C), i1 = Math.floor((t.x + h) / C), j0 = Math.floor((t.y - h) / C), j1 = Math.floor((t.y + h) / C), k0 = Math.floor((t.z - h) / C), k1 = Math.floor((t.z + h) / C);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) { const id = `${i},${j},${k}`; if (!want.has(id) || first) want.set(id, first || want.get(id)); }
    };
    if (c) {
      for (const b of this.bodies) add(b.rb.translation(), b.size * 0.75 + M, !b.rb.isSleeping() && !calmFrozen(b.rb));
      if (pieceLife() > 1) for (const pc of this.pieces) add(pc.rb.translation(), 0.5 * s0, false);
    }
    const missing = [...want.keys()].filter((id) => !this.cells.has(id)).sort((a, b) => want.get(b) - want.get(a)); // (awake ones first)
    let dropped = false;
    if (this.cells.size > want.size + 64) for (const [k, cell] of this.cells) if (!want.has(k)) { if (cell.col) this.world.removeCollider(cell.col, false); this.cells.delete(k); dropped = true; } // (a few spare stay: coming back is free)
    if (!changed && !missing.length && !dropped) return;
    this.staticDirty = false;
    this.staticKey = [c, gy, c?.userData.patched];
    // who is woken: everything when the walking collision was built anew; else only what lies near what changed (a
    // part that came loose, a floor that broke: wakeNear) — waking every resting thing at each copy (each part that
    // came off, each step of the area following you) made them all hop as they settled again (dancing)
    if (changed) {
      const near = this.wakeAt || [];
      this.keepAsleep = [];
      for (const b of this.bodies) {
        const frozen = calmFrozen(b.rb);
        if (!frozen && b.rb.isSleeping() === false) continue;
        const t = b.rb.translation(), r = b.size * 0.75 + 0.3 * s0;
        if (rebuilt || near.some((bx) => bx.distanceToPoint(_p.set(t.x, t.y, t.z)) <= r)) { if (frozen) this.thaw(b); else b.rb.wakeUp(); } // (what rested on what broke away falls now)
        else if (frozen) continue;
        else this.keepAsleep.push(b.rb); // (Rapier wakes it at the next step, meeting the new copy: put back to sleep then)
      }
      this.wakeAt = null;
    }
    // build the missing cells — within STATIC_BUDGET ms a frame (at least one): a burst of new cells spreads over a few
    // frames (meanwhile the ground plate and the cells already there hold things)
    const t0 = performance.now();
    let tris = 0;
    for (const id of missing) {
      if (tris && performance.now() - t0 > STATIC_BUDGET) { this.staticDirty = false; break; }
      const [i, j, k] = id.split(',').map(Number);
      const box = new THREE.Box3(new THREE.Vector3(i * C, j * C, k * C), new THREE.Vector3((i + 1) * C, (j + 1) * C, (k + 1) * C));
      const v = [];
      c.geometry.boundsTree.shapecast({
        intersectsBounds: (bb) => bb.intersectsBox(box),
        intersectsTriangle: (tri, fi) => {
          if (v.length >= MAX_CELL * 9 || !box.intersectsTriangle(tri) || this.skip.has(objectForFace(c, fi))) return false;
          v.push(tri.a.x, tri.a.y, tri.a.z, tri.b.x, tri.b.y, tri.b.z, tri.c.x, tri.c.y, tri.c.z);
          return false;
        },
      });
      let col = null;
      if (v.length) {
        const idx = new Uint32Array(v.length / 3); for (let q = 0; q < idx.length; q++) idx[q] = q;
        const desc = R.ColliderDesc.trimesh(new Float32Array(v), idx, R.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES); // (no merging of shared points: much quicker to build)
        if (desc) col = this.world.createCollider(desc.setFriction(0.8));
      }
      this.cells.set(id, { col, box });
      tris += v.length / 9 + 1;
    }
    this.staticTris = 0; for (const cell of this.cells.values()) if (cell.col) this.staticTris++; // (cells with faces: performance)
  }

  /** At the next copy of the floor, wake the loose things near world box bx (what changed there). */
  wakeNear(bx) { if (bx && !bx.isEmpty()) (this.wakeAt ||= []).push(bx.clone()); }

  /** The layer the player stands on (from the walking collision), or null. */
  underPlayer() {
    const app = this.app, c = app.collider, p = app.player;
    if (!c) return null;
    _ray.origin.set(p.feet.x, p.feet.y + 0.2, p.feet.z); _ray.direction.set(0, -1, 0);
    this.markSkip();
    const hit = firstHit(c, _ray, 0, 0.6);
    return hit ? objectForFace(c, hit.faceIndex) : null;
  }

  /** Before the walking frame moves you: where you were. */
  before(player) { if (this.bodies.length) (this.feet0 || (this.feet0 = new THREE.Vector3())).copy(player.feet); }

  /** Settings density changed: loose things weigh what it says now (their parts in the same shares). */
  reweigh() {
    const d = settings.walkDensity || 500;
    if (!this.density) this.density = d;
    if (d === this.density) return;
    const k = d / this.density;
    this.density = d;
    for (const b of this.bodies) {
      for (let i = 0, n = b.rb.numColliders(); i < n; i++) { const c = b.rb.collider(i); c.setMass(c.mass() * k); }
      b.mass *= k; b.rb.wakeUp();
    }
  }

  /** Each walking frame, after you moved: you against the loose things (pushing them), then the simulation. */
  step(dt, player, noclip) {
    if (!(this.bodies.length || this.pieces.length) || !this.world || dt <= 0) return;
    const frameDt = dt;
    dt = Math.min(dt, 1 / 20);
    this.markSkip();
    this.reweigh();
    this.updateStatic();
    const w = this.world;
    if (!noclip && this.feet0 && this.bodies.length) {
      const col = this.playerCollider(player), f0 = this.feet0;
      col.setTranslation({ x: f0.x, y: f0.y + player.height / 2, z: f0.z });
      const want = { x: player.feet.x - f0.x, y: player.feet.y - f0.y, z: player.feet.z - f0.z };
      const held = this.held?.b?.rb;
      const shards = this.pieceSet;
      this.cc.computeColliderMovement(col, want, undefined, undefined, (c) => { const p = c.parent(); return !!p && p !== held && !shards.has(p.handle) && (!p.isFixed() || calmFrozen(p)); }); // (not the model's own fixed copies — you walk on the model as before — but a frozen loose thing: you bump it and it moves again) // (what you carry and shattered pieces don't block you)
      const got = this.cc.computedMovement();
      player.feet.set(f0.x + got.x, f0.y + got.y, f0.z + got.z);
      if (want.y < 0 && got.y > want.y + 1e-4) { player.velocity.y = 0; player.onGround = true; player.groundTime = 0; } // standing on one
      this.pushes(want, frameDt, dt);
    }
    const hz = stepHz(), n = this.slowSteps > 0 ? 1 : Math.max(1, Math.ceil(dt * hz - 0.01)); // (Physics quality: 30 · 60 · 120 steps a second; slow steps: one a frame)
    if (this.slowSteps > 0) this.slowSteps--;
    if (w.integrationParameters && w.integrationParameters.numSolverIterations !== solverPasses()) w.integrationParameters.numSolverIterations = solverPasses();
    w.timestep = dt / n;
    const calm = calmOn(), ps = this.app.personScale || 1; // (Calm physics: calmphys.js)
    calmWorld(w);
    for (let i = 0; i < n; i++) {
      this.carry(dt / n);
      const hb = this.held?.b?.rb, hv = hb && hb.linvel(); // (what you carry: its speed before the step — the step's change is the hit: heldHit)
      const snap = calm ? calmBefore([...this.bodies.map((b) => [b.rb, b.born]), ...this.pieces.map((pc) => [pc.rb, pc.born])], this.held?.b?.rb) : null;
      const ts = performance.now();
      if (calm) w.step(this.evq ||= new R.EventQueue(false), calmHooks); else w.step(); // (Calm: with the tangle filter)
      if (performance.now() - ts > SLOW_STEP) this.slowSteps = 30; // (half a second of single steps: the frame time stops growing with more steps)
      if (this.keepAsleep?.length) { for (const rb of this.keepAsleep) if (rb.isValid?.() !== false) rb.sleep(); this.keepAsleep = null; } // (updateStatic)
      if (snap) calmAfter(snap, dt / n, ps);
      if (hv && this.held?.b?.rb === hb) heldHit(this, this.held, hv, hb.linvel());
    }
    if (calm) calmTangles(w, this.bodies, dt, ps); // (deep in each other: let go of each other)
    if (calm) calmSettle(this.bodies.map((b) => [b.rb]), dt, this.held?.b?.rb, ps); // (rocking for ever: to sleep)
    if (calm) { // jittering on the spot for ever: frozen; a fast thing coming near thaws what it reaches
      if (calmFrozenCount()) for (const b of this.bodies) {
        if (b.gone || calmFrozen(b.rb) || b.rb.isSleeping()) continue;
        const v = b.rb.linvel();
        if (Math.hypot(v.x, v.y, v.z) < 3 * ps) continue; // (really fast: a thing sliding by wakes nothing)
        const t = b.rb.translation();
        for (const y of this.bodies) {
          if (y.gone || !calmFrozen(y.rb)) continue;
          const ty = y.rb.translation();
          if (Math.hypot(t.x - ty.x, t.y - ty.y, t.z - ty.z) <= (b.size + y.size) / 2 + 0.1 * ps) this.thaw(y);
        }
      }
      calmFreeze(this.bodies.filter((b) => !b.gone).map((b) => [b.rb, b.size]), dt, this.held?.b?.rb, ps);
    } else if (calmFrozenCount()) for (const b of this.bodies) this.thaw(b); // (Calm physics turned off: as it was)
    this.crush(dt); // heavy things on Breakable ones
    const gy = this.app.physGroundY?.() ?? this.app.groundY;
    for (const b of this.bodies) {
      const t = b.rb.translation();
      if (gy != null && t.y < gy) { // its centre under the ground plate (it went through after all): back on top, not falling
        // lifted only by what is under the ground, from its lowest point — a thin panel lying flat has its centre a
        // hair above the ground: lifting it half its size (as before) dropped it again, over and over (dancing)
        _box.setFromObject(b.obj);
        const under = gy - _box.min.y;
        if (_box.isEmpty() || under > 0.003 * (this.app.personScale || 1)) {
          const v = b.rb.linvel();
          b.rb.setTranslation({ x: t.x, y: t.y + (_box.isEmpty() ? b.size / 2 : under + 0.002), z: t.z }, true);
          b.rb.setLinvel({ x: v.x * 0.5, y: Math.max(0, v.y), z: v.z * 0.5 }, true);
          b.dirty = true;
        }
      }
      if (!b.rb.isSleeping() || b.dirty) {
        this.sync(b); b.dirty = false;
        if (b.detached) for (const c of this.bodies) if (b.detached.has(c.obj)) c.dirty = true; // (parts that came off: placed again, not carried along)
      }
      this.landing(b);
      if (this.held?.b === b && b.gone) this.release(); // (what you carried broke up or came apart: nothing left in your hand)
    }
    const now = performance.now();
    for (const pc of [...this.pieces]) {
      const t = pc.rb.translation(), r = pc.rb.rotation(), age = (now - pc.born) / 1000;
      if (gy != null && t.y < gy - 0.02) { const v = pc.rb.linvel(); pc.rb.setTranslation({ x: t.x, y: gy + 0.02, z: t.z }, true); pc.rb.setLinvel({ x: v.x, y: Math.abs(v.y) * 0.1, z: v.z }, true); } // (the ground plate holds pieces too)
      const life = pieceLife(), fd = pieceFade();
      if (age >= life) { this.dropPiece(pc); continue; } // (gone after pieceLife s: less to simulate and draw)
      const fade = age > life - fd ? (life - age) / fd : 1; // shrinks away in its last pieceFade s
      if (pc.rb.isSleeping() && fade === 1) continue;
      pc.mesh.matrix.compose(_p.set(t.x, t.y, t.z), _q.set(r.x, r.y, r.z, r.w), fade === 1 ? _one : _sc.setScalar(Math.max(0.01, fade)));
      pc.mesh.matrixWorld.copy(pc.mesh.matrix); // (the Gun's aim: it has no parent)
      pc.draw.set(pc.mesh.matrix);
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
      if (rb && calmFrozen(rb) && c.normal2.y >= -0.6) this.thawRb(rb); // (you walk into it, not stand on it: it moves again)
      if (!rb || !rb.isDynamic() || seen.has(rb.handle) || this.pieceSet.has(rb.handle)) continue;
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
      if (this.running && vp >= 1 && this.held?.b?.rb !== rb) runInto(this, this.bodies.find((x) => x.rb === rb && !x.gone), { x: ux, z: uz }, vp); // running into it: its Breakable parts shatter (bodyhit.js)
    }
  }

  /** Is mesh m Breakable (bodyhit.js)? */
  breakableMesh(m) { return behaviourOfMesh(m) === 'breakable'; }

  /** (bodyhit.js) */
  get BREAK_AT() { return BREAK_AT; }

  /**
   * A Bendable thing that stopped hard (fell, was thrown, hit a wall): it bends where it hit — its surface on the
   * side it was moving to is pushed in, deeper the harder it landed (not while you carry it).
   */
  landing(b) {
    if (b.gone) return;
    const v = b.rb.linvel();
    let was = b.vel;
    b.vel = { x: v.x, y: v.y, z: v.z };
    const held = this.held?.b === b; // what you carry hits as well — when it really touches something (swinging through the air is no hit: bodyhit.js)
    let dv, sp;
    if (held) { // (your hand sets its speed each step: the hit is what a physics step itself changed — heldHit)
      const h = this.held, hit = heldImpact(h);
      if (!heldNewContact(this, b) || !hit) return; // (only a new touch: dragging it along the floor is no hit)
      ({ was, dv, sp } = hit);
    } else {
      if (!was) return;
      dv = Math.hypot(v.x - was.x, v.y - was.y, v.z - was.z); sp = Math.hypot(was.x, was.y, was.z);
    }
    const fresh = !held && performance.now() - (b.born || 0) < DETACH_GRACE * 1000; // (in your hand too it comes apart a level when it hits hard)
    if (!fresh && dv >= DETACH_AT && sp >= DETACH_AT && this.breakablesOff(b)) b.bendable = null; // (its Breakable parts fly off first; they break at their own next hit)
    if (b.gone) return;
    if (!b.bendable) {
      b.bendable = []; b.breakable = [];
      b.obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart && !(b.detached && [...b.detached].some((x) => isInside(m, x)))) { const k = behaviourOfMesh(m); if (k === 'bendable') b.bendable.push(m); if (k === 'breakable') b.breakable.push(m); } });
    }
    if (b.breakable.length && dv >= BREAK_AT && sp >= BREAK_AT) this.breakOnLanding(b, was, dv);
    if (held || !calmOn() || (b.gen || 0) < CHAIN) { // (Calm physics: knocked loose by something knocked loose — it knocks nothing more off others)
      if (dv >= HIT_DETACH_AT && sp >= HIT_DETACH_AT) this.hitDetachables(b, was, dv); // what it fell on / ran into
      if (dv >= HIT_BEND_AT && sp >= HIT_BEND_AT) this.hitBendables(b, was, dv);
      if (dv >= HIT_BREAK_AT && sp >= HIT_BREAK_AT) this.hitBreakables(b, was, dv);
    }
    if (!fresh && dv >= DETACH_AT && sp >= DETACH_AT) { // a hard hit: the next level of its tree comes off (each part with what is under it)
      const parts = this.nextLevel(b);
      const jit = () => (Math.random() - 0.5) * 2;
      for (const nb of this.detachAll(parts, b)) { // (the whole level at once)
        { const km = nb.rb.mass(); nb.rb.applyImpulse({ x: jit() * km, y: Math.abs(jit()) * km, z: jit() * km }, true); } // (they jump off a little)
        nb.vel = null; // (one level per hit: this hit doesn't count for it again)
      }
      if (parts.length) { b.bendable = null; return; } // (what is left of it: looked at again next time)
    }
    if (dv < BEND_AT || sp < BEND_AT || !b.bendable.length) return;
    const dir = new THREE.Vector3(was.x, was.y, was.z).normalize(), t = b.rb.translation();
    const rc = new THREE.Raycaster(new THREE.Vector3(t.x, t.y, t.z).addScaledVector(dir, b.size * 1.5), dir.clone().negate(), 0, b.size * 3);
    const hit = rc.intersectObjects(b.bendable, false)[0];
    if (!hit) return;
    const { depth, r, w } = this.hitDent(b.mass, b.size, dv); // (as much as it would dent something else — more than a Gun ball)
    this.impacts.dent(hit.object, hit.point, dir.negate(), Math.min(depth, b.size * 0.3 * w * w), Math.min(r, b.size * 0.6 * w));
  }

  /**
   * A Breakable thing that landed hard (fell on the ground, was thrown at a wall): the faces where it hit shatter
   * into loose pieces — a wider patch the harder it landed; from 3 × BREAK_AT all of it. When nothing of it is left
   * it stops being a body (it comes back when you leave walk mode, like everything).
   */
  breakOnLanding(b, was, dv) {
    const s = this.app.personScale || 1, dir = new THREE.Vector3(was.x, was.y, was.z).normalize(), t = b.rb.translation();
    const all = dv >= BREAK_AT * 3, r = all ? b.size * 2 : Math.min(b.size, 0.2 * s * Math.pow(dv / BREAK_AT, 1.5));
    const rc = new THREE.Raycaster(new THREE.Vector3(t.x, t.y, t.z).addScaledVector(dir, b.size * 1.5), dir.clone().negate(), 0, b.size * 3);
    const hit = rc.intersectObjects(b.breakable, false)[0];
    if (!hit && !all) return;
    const splash = dir.clone().multiplyScalar(-Math.hypot(was.x, was.y, was.z) * 0.6); // (bouncing back off what it hit)
    const scene = this.app.viewer.scene;
    for (const m of all ? b.breakable : [hit.object]) {
      const at = hit && hit.object === m ? hit : { point: new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3()), faceIndex: 0 };
      const pieces = this.impacts.shatter(m, at.faceIndex, at.point, r);
      if (pieces.length) this.addPieces(pieces, splash, scene);
    }
    // nothing left to draw: the body goes (its shape would still bump into things)
    let left = 0;
    b.obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart && m.geometry?.index) left += m.geometry.index.count; else if (m.isMesh && !m.userData.lookPart) left += m.geometry?.attributes?.position?.count || 0; });
    if (!left) { b.gone = true; b.rb.setEnabled(false); }
  }

  /**
   * Show the body where Rapier has it: its world matrix, then in its parent's space. That matrix is used as it is
   * (matrixAutoUpdate off while loose): under a parent scaled differently along its axes, a turned child needs a
   * shear, which position / rotation / scale can't hold — rebuilt from them, it stretched more the more it turned
   * (the long spikes and blades flying around). Position, rotation and scale are still kept near it, for readers.
   */
  sync(b) {
    const t = b.rb.translation(), r = b.rb.rotation();
    _t.compose(_p.set(t.x, t.y, t.z), _q.set(r.x, r.y, r.z, r.w), _one).multiply(b.offset);
    const par = b.obj.parent;
    if (par) { par.updateWorldMatrix(true, false); _m.copy(par.matrixWorld).invert().multiply(_t); } else _m.copy(_t);
    _m.decompose(b.obj.position, b.obj.quaternion, b.obj.scale);
    b.obj.matrixAutoUpdate = false;
    b.obj.matrix.copy(_m);
    b.obj.matrixWorldNeedsUpdate = true;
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
    const now = this.bodies.map((b) => [b.obj.position.clone(), b.obj.quaternion.clone(), b.obj.scale.clone(), b.obj.matrix.clone(), b.obj.matrixAutoUpdate]);
    const put = (b, [p, q, s, mat, auto = true]) => {
      b.obj.position.copy(p); b.obj.quaternion.copy(q); b.obj.scale.copy(s);
      b.obj.matrixAutoUpdate = auto;
      if (auto) b.obj.updateMatrix(); else b.obj.matrix.copy(mat); // (loose: its exact matrix — sync)
      b.obj.matrixWorldNeedsUpdate = true; b.obj.updateMatrixWorld(true);
    };
    this.bodies.forEach((b) => put(b, b.start));
    try { return fn(); } finally { this.bodies.forEach((b, i) => put(b, now[i])); }
  }

  /** Leaving walk mode (or another scene): everything back where it was, the walking collision with it again. */
  reset() { // (each step on its own: one that fails must not keep you in walk mode — main.js setOrbit — nor stop the rest; the first error is thrown at the end)
    let err = null;
    const safe = (fn) => { try { fn(); } catch (e) { err ||= e; console.error('Walk physics reset:', e); } };
    this.detList = null; this.bendList = null; this.breakList = null;
    safe(() => this.app.gun?.reset());
    let dented = false, split = false;
    safe(() => { dented = this.impacts.restore(); }); // shattered and dented meshes back as they were
    safe(() => { split = this.islands.restore(); });
    if (split || dented) safe(() => this.app.scheduleColliderRebuild?.()); // (Detachable meshes whole again)
    for (const pc of [...this.pieces]) safe(() => this.dropPiece(pc));
    this.pieces = [];
    safe(() => { this.pieceDraw?.clear(); this.pieceGroup?.removeFromParent(); });
    this.pieceDraw = null;
    if (!this.bodies.length && !this.world) { if (err) throw err; return; }
    const n = this.bodies.length;
    for (const b of this.bodies) safe(() => {
      const [p, q, s] = b.start;
      b.obj.position.copy(p); b.obj.quaternion.copy(q); b.obj.scale.copy(s);
      b.obj.matrixAutoUpdate = true; b.obj.updateMatrix(); b.obj.updateMatrixWorld(true); // (sync had set its matrix itself)
    });
    this.skip.clear(); this.held = null; this.density = 0; this.batch = false; this.knocking?.clear();
    clearTimeout(this.floorTimer); this.floorTimer = this.floorSince = null; safe(() => this.floorMeshes?.clear());
    this.bodies = [];
    safe(() => this.world?.free());
    safe(() => { calmForget(); this.evq?.free?.(); });
    this.evq = null;
    this.world = null; this.cc = null; this.capsule = null; this.fixed = []; this.cells = null; this.staticKey = null;
    if (err) throw err;
    if (n) {
      this.app.toast(`${n === 1 ? 'The loose thing is' : `${n} loose things are`} back in place`, '', 1400);
    }
  }
}

/** Is a inside b (or b itself)? */
/** Has mesh m any triangles left (a shattered part's mesh can be empty)? */
function hasTris(m) { const g = m.geometry; return !!g && (g.index ? g.index.count : g.attributes?.position?.count || 0) >= 3; }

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
