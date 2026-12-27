// Long operations (Repair mesh, Subdivide / Smooth …): the progress card with a bar while they run, so a big mesh
// doesn't look frozen. The work gives the browser a frame now and then (await tick(…)) to paint the bar; the card
// shows only once the work has taken a moment (quick ones on small meshes don't flash it). Work that goes in steps
// gets a Cancel button: the next tick throws Cancelled and the work puts back what it changed (tick.commit() marks
// the point after which it finishes anyway). One long step (a Boolean) can't be stopped — its card has no Cancel.
const SHOW_AFTER = 150; // ms before the card shows
const SLICE = 40;       // ms of work between two paints

/** Thrown by tick once Cancel was pressed. */
export class Cancelled extends Error { constructor() { super('Cancelled'); this.name = 'Cancelled'; } }

const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/**
 * Run fn(tick) with the progress card: tick(text, frac) sets the card's text and bar (frac 0…1, or null: no share
 * known) and lets the page paint when the slice is used up. One long operation at a time: returns undefined
 * (and does nothing) while another runs. The card goes away at the end, also on an error.
 */
export async function runBusy(app, fn, now = null) {
  if (app._busyOp) { app.toast('Still working on the last one…', '', 1200); return undefined; }
  const t0 = performance.now();
  let last = t0, shown = false, text = 'Working…', frac = null;
  const job = { cancel: false, open: !now }; // open: Cancel can still stop it
  const foot = document.getElementById('loading-foot'), btn = document.getElementById('loading-cancel');
  const showCancel = () => {
    if (!foot || !job.open) return;
    foot.hidden = false; document.getElementById('loading-pct').textContent = '';
    btn.onclick = () => { job.cancel = true; text = 'Cancelling…'; app.progress(text, frac); };
  };
  const tick = async (t, f) => {
    if (job.cancel && job.open) throw new Cancelled();
    if (t != null && !job.cancel) text = t;
    frac = f === undefined ? frac : f;
    const now = performance.now();
    if (!shown && now - t0 > SHOW_AFTER) { shown = true; document.body.classList.add('busy-op'); }
    if (shown) { app.progress(text, frac); showCancel(); }
    if (now - last > SLICE) { await frame(); last = performance.now(); }
    if (job.cancel && job.open) throw new Cancelled();
  };
  /** From here the work finishes (stopping would leave half a change): Cancel goes away. */
  tick.commit = () => { job.open = false; if (foot) foot.hidden = true; };
  app._busyOp = true;
  // now: one long step that can't report how far it is (a Boolean, a big mesh's preparing) — the card shows at
  // once with this text and a moving bar, and gets painted before the work starts
  if (now) { shown = true; text = now; document.body.classList.add('busy-op'); app.progress(text, null); await frame(); await frame(); last = performance.now(); }
  try { return await fn(tick); } catch (e) {
    if (e instanceof Cancelled) { app.toast('Cancelled — nothing changed', '', 1400); return undefined; }
    throw e;
  } finally {
    app._busyOp = false;
    if (btn) btn.onclick = null;
    if (shown) { app.doneLoading(); document.body.classList.remove('busy-op'); }
  }
}

/** Drive a generator that yields [text, frac] (sync work cut in pieces) with tick; returns its return value. */
export async function drive(gen, tick, from = 0, to = 1) {
  for (;;) {
    const { value, done } = gen.next();
    if (done) return value;
    await tick(value[0], value[1] == null ? null : from + (to - from) * value[1]);
  }
}

/** The same generator run straight through (no progress): for callers that need the result at once. */
export function runSync(gen) {
  for (;;) { const { value, done } = gen.next(); if (done) return value; }
}
