// Performance: adaptive resolution and the readout next to the FPS counter.
// - Under Max frame rate (below 60), slow / quick are measured against the cap (30 fps: under 22.5 is slow).
// - Adaptive resolution (Settings → View → Model → Adaptive resolution, on by default): when frames get slow
//   (under ~45 fps for 2 s), the view draws at a lower pixel ratio (−0.25 a step, down to half the screen's, at
//   least 1); when they are quick again (55+ fps for 4 s) it steps back up to the screen's (at most 2). The
//   outline, AO and line widths follow the renderer's pixel ratio by themselves.
// - Readout (Show FPS): fps · draw calls · triangles · resolution · loose bodies and pieces · physics ms.
import { settings } from './settings.js';

const LOW_FPS = 45, HIGH_FPS = 55, DOWN_AFTER = 2, UP_AFTER = 4, STEP = 0.25; // (seconds of slow / quick frames)

export class Perf {
  constructor(app) {
    this.app = app;
    this.max = Math.min(window.devicePixelRatio || 1, 2);
    this.min = Math.max(1, this.max / 2);
    this.slow = 0; this.quick = 0; this.t = 0; this.t0 = null; this.frames = 0;
    this.physMs = 0;
  }

  /** The renderer's pixel ratio now. */
  get ratio() { return this.app.viewer.renderer.getPixelRatio(); }

  /** Draw at pixel ratio r (the composer and the canvas size follow). */
  setRatio(r) {
    const v = this.app.viewer;
    if (Math.abs(r - this.ratio) < 0.01) return;
    v.renderer.setPixelRatio(r);
    v.composer?.setPixelRatio(r);
    v.resize();
  }

  /** Physics took ms this frame (smoothed for the readout). */
  physics(ms) { this.physMs += (ms - this.physMs) * 0.1; }

  /** Each frame: count it; once a second decide on the resolution. */
  update() {
    const now = performance.now();
    this.t0 ??= now;
    this.frames++; this.t = (now - this.t0) / 1000; // (the real clock: the frame's dt is capped, slow frames would stretch the second)
    if (this.app.viewer.idle) this.idled = true; // (frames skipped on purpose: not slow)
    if (this.t < 1) return;
    const fps = this.frames / this.t, idled = this.idled;
    this.frames = 0; this.t = 0; this.t0 = now; this.idled = false;
    if (idled) { this.slow = this.quick = 0; return; }
    if (settings.adaptiveRes === false || document.hidden) { if (this.ratio !== this.max && settings.adaptiveRes === false) this.setRatio(this.max); this.slow = this.quick = 0; return; }
    const cap = +settings.maxFps || 0, k = cap > 0 && cap < 60 ? cap / 60 : 1; // (under a frame rate cap: slow / quick against the cap)
    if (fps < LOW_FPS * k) { this.slow++; this.quick = 0; } else if (fps >= HIGH_FPS * k) { this.quick++; this.slow = 0; } else { this.slow = this.quick = 0; }
    if (this.slow >= DOWN_AFTER && this.ratio > this.min) { this.setRatio(Math.max(this.min, this.ratio - STEP)); this.slow = 0; }
    if (this.quick >= UP_AFTER && this.ratio < this.max) { this.setRatio(Math.min(this.max, this.ratio + STEP)); this.quick = 0; }
  }

  /** The FPS counter's text. */
  readout(fps) {
    const info = this.app.viewer.renderer.info.render, ph = this.app.walkPhys;
    const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : `${n}`);
    const parts = [`${fps} fps`, `${info.calls} draws`, `${k(info.triangles)} tris`, `${this.ratio.toFixed(2)}×`];
    const n = (ph?.bodies?.length || 0) + (ph?.pieces?.length || 0);
    if (n || this.physMs > 0.05) parts.push(`${n} bodies · ${this.physMs.toFixed(1)} ms phys`);
    return parts.join(' · ');
  }
}
