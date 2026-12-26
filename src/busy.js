// Long operations (Repair mesh, Subdivide / Smooth …): the progress card with a bar while they run, so a big mesh
// doesn't look frozen. The work gives the browser a frame now and then (await tick(…)) to paint the bar; the card
// shows only once the work has taken a moment (quick ones on small meshes don't flash it).
const SHOW_AFTER = 150; // ms before the card shows
const SLICE = 40;       // ms of work between two paints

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
  const tick = async (t, f) => {
    if (t != null) text = t;
    frac = f === undefined ? frac : f;
    const now = performance.now();
    if (!shown && now - t0 > SHOW_AFTER) { shown = true; document.body.classList.add('busy-op'); }
    if (shown) app.progress(text, frac);
    if (now - last > SLICE) { await frame(); last = performance.now(); }
  };
  app._busyOp = true;
  // now: one long step that can't report how far it is (a Boolean, a big mesh's preparing) — the card shows at
  // once with this text and a moving bar, and gets painted before the work starts
  if (now) { shown = true; text = now; document.body.classList.add('busy-op'); app.progress(text, null); await frame(); await frame(); last = performance.now(); }
  try { return await fn(tick); } finally {
    app._busyOp = false;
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
