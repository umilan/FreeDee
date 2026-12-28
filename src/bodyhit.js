// Your body and what you carry as things that hit (walk mode, walkphys.js):
// - running (Shift) into a Breakable part in place shatters it where you ran into it (walking into a Detachable part
//   knocks it off: walkphys touches); running into a loose thing shatters its Breakable parts;
// - what you carry (Grab) hitting something counts as a hit, as when it is thrown — only when it really touches
//   something (swinging it through the air is no hit).
import * as THREE from 'three';
import { isDetachable } from './behave.js';
import { settings } from './settings.js';

/** Settings → Walk → Physics → Body impact (×, 0: your body knocks off and breaks nothing). */
export function bodyPower() { return THREE.MathUtils.clamp(settings.bodyPower ?? 1, 0, 20); }

/** Settings → Walk → Physics → Body breaks things (off: your body only moves things). */
export function bodyBreaks() { return settings.bodyBreaks !== false; }

/**
 * Did the carried loose thing b just run into something — a touch (on anything but your hand and you) that it didn't
 * have 0.2 s ago: another thing, or a surface facing another way (the model is one collider: its floor and walls
 * told apart by their normals)? Dragged along the floor or pressed on a wall it keeps the same touch: no new hit.
 */
export function heldNewContact(ph, b) {
  const w = ph.world, h = ph.held, hand = h?.hand;
  if (!w || !h) return false;
  const now = performance.now(), was = h.touches || [], cur = [];
  for (let i = 0, n = b.rb.numColliders(); i < n; i++) {
    const c = b.rb.collider(i);
    w.contactPairsWith(c, (o) => {
      const op = o.parent(); // (Rapier hands out new wrappers: compared by handle)
      if ((op && (op.handle === hand?.handle || op.handle === b.rb.handle)) || o.handle === ph.capsule?.handle) return; // (the model's floor copy: a collider with no body)
      w.contactPair(c, o, (m) => {
        if (!m.numContacts()) return;
        const nm = m.normal(), k = o.handle;
        if (cur.some((t) => t.k === k && t.x * nm.x + t.y * nm.y + t.z * nm.z > 0.7)) return;
        const old = was.find((t) => t.k === k && Math.abs(t.x * nm.x + t.y * nm.y + t.z * nm.z) > 0.7); // (the same surface: either side of the pair)
        cur.push({ k, x: nm.x, y: nm.y, z: nm.z, t: old ? old.t : now });
      });
    });
  }
  h.touches = cur;
  return cur.some((t) => now - t.t < 200);
}

/**
 * What you carry, after one physics step: how much the step changed its speed (before → after, m/s) — your hand
 * resets its speed each step, so only the step's own change is a hit. The biggest of the frame is kept on h
 * (hitDv, with the speed it had then: hitWas) for landing.
 */
export function heldHit(ph, h, before, after) {
  const dv = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
  if (dv > (h.hitDv || 0)) { h.hitDv = dv; h.hitWas = { x: before.x, y: before.y, z: before.z }; }
}

const HELD_HIT_AT = 12; // m/s a physics step changes what you carry by: a hit (swinging it through the air: ~7)

/**
 * The hit what you carry took this frame (heldHit), read once: { was, dv, sp } as landing uses them — a step's change
 * of 12 m/s counts as a hard hit (DETACH_AT 3), 4× less, up to 12 — or null (no hit).
 */
export function heldImpact(h) {
  const dv = h.hitDv || 0, w = h.hitWas;
  h.hitDv = 0;
  if (dv < HELD_HIT_AT || !w) return null;
  const eff = Math.min(dv / 4, 12), l = Math.hypot(w.x, w.y, w.z);
  const k = l > 1e-3 ? eff / l : 0;
  return { was: { x: w.x * k, y: w.y * k, z: w.z * k }, dv: eff, sp: k ? eff : 0 };
}

/**
 * Running: the Breakable parts in place that rays from your body (at three heights, the way you run) meet within a
 * hand's width shatter there. dir: unit vector (y 0); speed m/s. Whether one broke.
 */
export function runBreak(ph, player, dir, speed) {
  const P = bodyPower();
  if (!P || !bodyBreaks()) return false;
  const list = ph.breakables().filter((m) => !isDetachable(m) && !ph.bodies.some((x) => !x.gone && isInside(m, x.obj))); // (Detachable: comes off first — touches; loose: runInto)
  if (!list.length) return false;
  if (!ph.world) { ph.ready(); if (!ph.world) return false; } // (its pieces fly in the physics world: loaded first — while it loads you still run into it)
  const s = ph.app.personScale || 1, rc = new THREE.Raycaster();
  rc.far = player.radius + 0.15 * s;
  for (const k of [0.25, 0.55, 0.85]) {
    rc.set(new THREE.Vector3(player.feet.x, player.feet.y + player.height * k, player.feet.z), dir);
    const hit = rc.intersectObjects(list, false)[0];
    if (hit && ph.breakAt(hit.object, hit, 0.35 * s * Math.sqrt(P), dir.clone().multiplyScalar(Math.min(speed, 6 * s) * 0.6 * P))) return true;
  }
  return false;
}

/** Running into loose thing b (from your move: dir, speed): its Breakable parts shatter where you hit it. */
export function runInto(ph, b, dir, speed) {
  const P = bodyPower();
  if (!b || b.gone || !P || !bodyBreaks()) return;
  if (!b.breakable) { // (as landing lists them)
    b.breakable = [];
    b.obj.traverse((m) => { if (m.isMesh && !m.userData.lookPart && !(b.detached && [...b.detached].some((x) => isInside(m, x))) && ph.breakableMesh(m)) b.breakable.push(m); });
  }
  if (!b.breakable.length) return;
  const was = { x: dir.x * speed, y: 0, z: dir.z * speed };
  ph.breakOnLanding(b, was, Math.max(speed, ph.BREAK_AT * 1.2) * Math.sqrt(P)); // (stronger: a wider hole — all of it from 3 × BREAK_AT)
}

function isInside(a, b) { for (let o = a; o; o = o.parent) if (o === b) return true; return false; }
