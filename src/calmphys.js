// Calm physics (Settings → Walk → Physics, on by default): keeps walk mode's loose things from "exploding". When a
// thing comes loose in a tight spot (a door in its frame, parts packed in a car), its shape starts inside its
// neighbours and the solver shoves them apart in one step — they fly off at tens of m/s, hit more, and the scene
// blows up. Here, in each physics step, a loose thing (or broken piece) may only GAIN so much speed and spin: slowing
// down (landing, stopping) is never limited, and what you do to it between steps (a Gun ball, a throw, Grab) counts
// in full. Overall speed and spin are capped too, and contacts push overlaps apart more softly.
import { settings } from './settings.js';

const GAIN = 80;       // m/s² (× person size): the most speed a step may add — gravity (9.8) and ordinary knocks fit
const SPIN_GAIN = 120; // rad/s²: the most spin a step may add
const YOUNG = 0.6;     // s: just come loose (or broken off) — for this long only about gravity's gain: overlaps it
const YOUNG_GAIN = 14; //   started in are sorted out by the solver's push (which moves it) without the speed it leaves
const YOUNG_SPIN = 6;  // rad/s²
const TOP = 18;        // m/s (× person size): top speed (a fall from ~16 m)
const TOP_SPIN = 14;   // rad/s: top spin
const SOFT = 12;       // contact stiffness (Rapier's contact_natural_frequency; its own: 30) — overlaps part gently

/** Whether Calm physics is on. */
export const calmOn = () => settings.calmPhysics !== false;

/** Contact stiffness for the world (on: softer). */
export function calmWorld(w) {
  const want = calmOn() ? SOFT : 30, ip = w.integrationParameters;
  if (ip && w._calmCnf !== want) { try { ip.contact_natural_frequency = want; w.integrationParameters = ip; } catch { /* (an older Rapier: no such knob) */ } w._calmCnf = want; }
}

/**
 * Before a step: the speeds of the awake rigid bodies (items: [rb, born (performance.now ms)]; skip: one not to
 * limit — the thing you hold).
 */
export function calmBefore(items, skip, now = performance.now()) {
  const out = [];
  for (const [rb, born] of items) {
    if (!rb || rb === skip || !rb.isDynamic()) continue;
    if (rb.isSleeping()) { out.push(rb, 0, 0, false); continue; } // (asleep: woken in the step, it may gain no more than from rest)
    const v = rb.linvel(), a = rb.angvel();
    out.push(rb, Math.hypot(v.x, v.y, v.z), Math.hypot(a.x, a.y, a.z), now - (born || 0) < YOUNG * 1000);
  }
  return out;
}

/** After the step (h: its length, s: person size): speed and spin gained in it brought back within the limits. */
export function calmAfter(snap, h, s = 1) {
  let n = 0;
  for (let i = 0; i < snap.length; i += 4) {
    const rb = snap[i], s0 = snap[i + 1], w0 = snap[i + 2], young = snap[i + 3];
    const v = rb.linvel(), sp = Math.hypot(v.x, v.y, v.z);
    const maxV = Math.min(Math.max(TOP * s, s0), s0 + (young ? YOUNG_GAIN : GAIN) * s * h); // (faster already — your hit: kept, not raised)
    if (sp > maxV && sp > 1e-6) { const k = maxV / sp; rb.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true); n++; }
    const a = rb.angvel(), wp = Math.hypot(a.x, a.y, a.z);
    const maxW = Math.min(Math.max(TOP_SPIN, w0), w0 + (young ? YOUNG_SPIN : SPIN_GAIN) * h);
    if (wp > maxW && wp > 1e-6) { const k = maxW / wp; rb.setAngvel({ x: a.x * k, y: a.y * k, z: a.z * k }, true); n++; }
  }
  return n;
}

const SLOW = new WeakMap(); // rigid body → how long it has been barely moving (s)
const SETTLE_V = 0.12, SETTLE_W = 0.4, SETTLE_T = 1; // m/s (× person size), rad/s, s

/**
 * After the frame's steps: a loose thing that has barely moved for a second is put to sleep — soft contacts can
 * keep it rocking a hair for ever otherwise (it wakes again when something hits it or what it lies on changes).
 */
export function calmSettle(items, dt, skip, s = 1) {
  for (const [rb] of items) {
    if (!rb || rb === skip || rb.isSleeping() || !rb.isDynamic()) continue;
    const v = rb.linvel(), a = rb.angvel();
    if (Math.hypot(v.x, v.y, v.z) < SETTLE_V * s && Math.hypot(a.x, a.y, a.z) < SETTLE_W) {
      const t = (SLOW.get(rb) || 0) + dt;
      if (t >= SETTLE_T) { rb.sleep(); SLOW.delete(rb); } else SLOW.set(rb, t);
    } else SLOW.delete(rb);
  }
}

const OVER = new Map(); // "body|body" → how long the two have been deep in each other (s)
const TANGLED = new Map(); // "body|body" → [rigid body, rigid body]: they don't collide until they come apart
const HOOKED = new Map(); // rigid body → in how many tangled pairs (its colliders ask the contact filter while > 0)
const TANGLE_T = 0.3; // s
const SCAN_EVERY = 3; // frames between looks for new tangles (the look costs: every contact of every loose thing)
const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
let scanN = 0, scanDt = 0;

/** Only the colliders of tangled things ask Rapier's contact filter (a JavaScript call per contact: costly for all). */
function hook(rb, d) {
  const n = (HOOKED.get(rb) || 0) + d;
  if (n > 0) HOOKED.set(rb, n); else HOOKED.delete(rb);
  if ((d > 0 && n === 1) || n === 0) {
    if (!rb.isValid?.()) return;
    for (let i = 0; i < rb.numColliders(); i++) rb.collider(i).setActiveHooks(n > 0 ? 1 : 0); // (ActiveHooks.FILTER_CONTACT_PAIRS)
  }
}
function tangle(a, b) { const k = key(a.handle, b.handle); if (TANGLED.has(k)) return; TANGLED.set(k, [a, b]); hook(a, 1); hook(b, 1); }
function untangle(k) { const p = TANGLED.get(k); if (!p) return; TANGLED.delete(k); hook(p[0], -1); hook(p[1], -1); }

/**
 * Rapier's contact filter (step's hooks): two loose things found tangled (calmTangles) pass through each other —
 * whatever else holds them (the ground, the floor, other things) still does.
 */
export const calmHooks = {
  filterContactPair(c1, c2, b1, b2) { return b1 != null && b2 != null && TANGLED.has(key(b1, b2)) ? 0 : 1; },
  filterIntersectionPair() { return true; },
};

/**
 * After the frame's steps (every SCAN_EVERY frames): two loose things deep in each other for TANGLE_T s —
 * squashed into each other, or one started inside the other's hull (a hull can't follow a hollow car) — get let go
 * of each other until their boxes part; else Rapier pushes them apart a little each step for ever, and the whole
 * pile shakes (dancing). bodies: [{ rb, size }]; s: the person size.
 */
export function calmTangles(world, bodies, dt, s = 1) {
  scanDt += dt;
  if (++scanN < SCAN_EVERY) return;
  dt = scanDt; scanN = 0; scanDt = 0;
  const size = new Map(bodies.map((b) => [b.rb.handle, b.size])), seen = new Set();
  for (const [k, [a, b]] of TANGLED) if (a.isValid?.() && b.isValid?.() && a.isSleeping() && b.isSleeping()) seen.add(k); // (both asleep: as they were)
  for (const b of bodies) {
    if (b.rb.isSleeping()) continue;
    for (let i = 0; i < b.rb.numColliders(); i++) {
      const c = b.rb.collider(i);
      world.contactPairsWith(c, (o) => {
        const ob = o.parent();
        if (!ob || ob.handle === b.rb.handle || !size.has(ob.handle)) return;
        const k = key(b.rb.handle, ob.handle);
        if (seen.has(k)) return;
        seen.add(k);
        if (TANGLED.has(k)) return;
        let d = 0;
        world.contactPair(c, o, (m) => { for (let j = 0; j < m.numContacts(); j++) d = Math.min(d, m.contactDist(j)); });
        if (-d > Math.max(0.02 * s, 0.15 * Math.min(b.size, size.get(ob.handle)))) {
          const t = (OVER.get(k) || 0) + dt;
          if (t >= TANGLE_T) { tangle(b.rb, ob); OVER.delete(k); } else OVER.set(k, t);
        } else OVER.delete(k);
      });
    }
  }
  for (const k of [...TANGLED.keys()]) if (!seen.has(k)) untangle(k); // (apart: they collide again)
  for (const k of OVER.keys()) if (!seen.has(k)) OVER.delete(k);
}

/** A new world (or none): forget the tangles (body handles are reused). */
export function calmForget() { OVER.clear(); TANGLED.clear(); HOOKED.clear(); scanN = 0; scanDt = 0; FROZEN.clear(); }

/** (For tests) how many pairs are let go of now. */
export function calmTangleCount() { return TANGLED.size; }

const FROZEN = new Set(); // rigid bodies Calm physics froze (made Fixed): they can't be shaken
const WATCH = new WeakMap(); // rigid body → { t, p, q }: where it was at the start of its watch
const FREEZE_T = 1.5, FREEZE_D = 0.08, FREEZE_A = 0.35; // s; m (× person size, + 5 % of its size); rad

/** Is this rigid body frozen by Calm physics? */
export function calmFrozen(rb) { return FROZEN.has(rb); }

/** How many are frozen. */
export function calmFrozenCount() { return FROZEN.size; }

/** Frozen rigid body rb moves again (at rest, awake). Whether it was frozen. */
export function calmThaw(rb) {
  if (!FROZEN.delete(rb)) return false;
  WATCH.delete(rb);
  if (rb.isValid?.() === false) return true;
  rb.setBodyType(0, true); // (RigidBodyType.Dynamic)
  rb.setLinvel({ x: 0, y: 0, z: 0 }, true); rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
  rb.wakeUp();
  return true;
}

/**
 * After the frame's steps: a loose thing that has got nowhere for FREEZE_T s — however it jitters on the spot, a
 * pile's parts kept each other hopping, waking each other out of sleep — is frozen where it is (Fixed): nothing
 * shakes it then. walkphys thaws it when something meant happens to it (you, the Gun, a fast thing near, a part
 * coming off, the floor under it). items: [rigid body, size]; skip: the one you hold.
 */
export function calmFreeze(items, dt, skip, s = 1) {
  for (const [rb, size] of items) {
    if (!rb || rb === skip || FROZEN.has(rb) || !rb.isDynamic()) continue;
    if (rb.isSleeping()) { WATCH.delete(rb); continue; } // (asleep already: as still as it gets)
    const t = rb.translation(), q = rb.rotation(), w = WATCH.get(rb);
    if (!w) { WATCH.set(rb, { t: 0, n: 0, p: [t.x, t.y, t.z], q: [q.x, q.y, q.z, q.w] }); continue; }
    if ((w.t += dt) < FREEZE_T) continue;
    const d = Math.hypot(t.x - w.p[0], t.y - w.p[1], t.z - w.p[2]);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(q.x * w.q[0] + q.y * w.q[1] + q.z * w.q[2] + q.w * w.q[3])));
    const still = d < FREEZE_D * s + 0.05 * size;
    if (still && (ang < FREEZE_A || ++w.n >= 3)) { // (spinning on the spot for 3 watches: still too)
      rb.setLinvel({ x: 0, y: 0, z: 0 }, false); rb.setAngvel({ x: 0, y: 0, z: 0 }, false);
      rb.setBodyType(1, false); // (RigidBodyType.Fixed)
      FROZEN.add(rb); WATCH.delete(rb);
    } else WATCH.set(rb, { t: 0, n: still ? w.n : 0, p: [t.x, t.y, t.z], q: [q.x, q.y, q.z, q.w] });
  }
}
