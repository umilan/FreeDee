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
    if (!rb || rb === skip || rb.isSleeping() || !rb.isDynamic()) continue;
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
