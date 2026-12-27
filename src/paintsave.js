// Paint kept with the session: the paint layer of every painted geometry (Paint brush strokes, baked decals) is
// stored in IndexedDB as a PNG under its own key ('paint:…'), with the layer's own texture coordinates when they
// were made for it (uv1…uv3: layerUv unwraps), and the session state lists { path, key } per painted mesh by its
// child-index path from entry.inner (like meshsave.js). On reload, after the mesh shapes came back, each listed mesh
// gets its paint layer again. Stored paint no saved state refers to is dropped.
import * as THREE from 'three';
import { idbGet, idbPut, idbDel, idbKeys, referencedGeoKeys } from './session.js';
import { layerOf, ensureLayer, hasPaint } from './paintlayer.js';

const saved = new WeakMap(); // geometry → the paint texture's version stored last

export class PaintSave {
  constructor(app) {
    this.app = app;
    this.pending = new Map(); // key → geometry waiting to be written
    this.timer = 0;
  }

  /** A copy of a whole model (Duplicate): its paint gets keys of its own, written at the next save. */
  forkKeys(entry) {
    entry.inner.traverse((o) => { const g = o.geometry; if (o.isMesh && g?.userData.paintKey) { delete g.userData.paintKey; saved.delete(g); } });
  }

  /** The { path, key } list of an entry's painted meshes, for the session state; changed paint gets written. */
  list(entry) {
    const out = [], src = entry.source?.id ?? 'x';
    const walk = (o, path) => {
      if (o.isMesh && !o.userData.lookPart && hasPaint(o.geometry)) {
        const g = o.geometry, ud = g.userData, L = layerOf(g);
        if (!ud.paintKey) ud.paintKey = `paint:${src}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        out.push({ path, key: ud.paintKey });
        if (saved.get(g) !== L.tex.version) this.pending.set(ud.paintKey, g);
      }
      o.children.forEach((c, i) => walk(c, path ? `${path}/${i}` : String(i)));
    };
    entry.inner.children.forEach((c, i) => walk(c, String(i)));
    if (this.pending.size) { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 400); }
    return out;
  }

  /** Write the changed paint (PNG), then drop stored paint no saved state refers to. */
  async flush() {
    const todo = [...this.pending];
    this.pending.clear();
    try {
      for (const [key, g] of todo) {
        const L = layerOf(g);
        if (!L) continue;
        const ver = L.tex.version;
        const blob = await new Promise((r) => L.ctx.canvas.toBlob(r, 'image/png'));
        if (!blob) continue;
        const uvName = L.uvName || 'uv', rec = { blob, uvName };
        if (uvName !== 'uv' && g.attributes[uvName]) rec.uv = g.attributes[uvName].array.slice(); // (made for the layer: kept too)
        await idbPut(key, rec);
        saved.set(g, ver);
      }
      const keep = referencedGeoKeys();
      for (const k of await idbKeys()) if (String(k).startsWith('paint:') && !keep.has(k)) await idbDel(k);
    } catch (err) {
      console.warn('FreeDee: could not keep the paint', err);
      if (!this.warned) { this.warned = true; this.app.toast('Paint could not be kept for next time (browser storage full)', 'warn', 5000); }
    }
  }

  /** Give an entry being restored its paint back (after its mesh shapes came back). */
  async restore(entry, list = []) {
    if (!list?.length) return;
    const at = (path) => { let o = entry.inner; for (const i of String(path).split('/')) { o = o?.children[+i]; if (!o) break; } return o || null; };
    const done = new Set();
    for (const { path, key } of list) {
      const o = at(path);
      if (!o?.isMesh || done.has(o.geometry)) continue;
      let rec = null;
      try { rec = await idbGet(key); } catch { /* no storage */ }
      if (!rec?.blob) continue;
      const g = o.geometry;
      if (rec.uvName && rec.uvName !== 'uv') {
        if (rec.uv && rec.uv.length === g.attributes.position.count * 2) g.setAttribute(rec.uvName, new THREE.BufferAttribute(rec.uv, 2));
        if (!g.attributes[rec.uvName]) continue; // (the shape changed under it: its paint no longer fits)
        g.userData.paintUvName = rec.uvName;
      } else if (!g.attributes.uv) continue;
      else g.userData.paintUvName = 'uv';
      let bmp = null;
      try { bmp = await createImageBitmap(rec.blob); } catch { continue; }
      const L = ensureLayer(g, o.userData.origMaterial ?? o.material, this.app.viewer.renderer), cv = L.ctx.canvas;
      L.ctx.clearRect(0, 0, cv.width, cv.height);
      L.ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close?.();
      L.tex.userData.painted = true;
      L.tex.needsUpdate = true;
      g.userData.paintKey = key;
      saved.set(g, L.tex.version);
      done.add(g);
    }
  }
}
