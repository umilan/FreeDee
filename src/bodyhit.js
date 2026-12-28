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

/** Is the carried loose thing b touching anything but your hand (the model's floor copy, another loose thing)? */
export function heldTouching(ph, b) {
  const w = ph.world, hand = ph.held?.hand;
  if (!w) return false;
  let hit = false;
  for (let i = 0, n = b.rb.numColliders(); i < n && !hit; i++) {
    const c = b.rb.collider(i);
    w.contactPairsWith(c, (o) => {
      if (hit || o.parent() === hand || o.parent() === b.rb || o === ph.capsule) return;
      w.contactPair(c, o, (m) => { if (m.numContacts() > 0) hit = true; });
    });
  }
  return hit;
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
