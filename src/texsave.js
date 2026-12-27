// Textures chosen with Replace texture (Material → the Texture tile, Actions → Replace texture) kept with the
// session, animated GIFs included: the image file is stored in IndexedDB under its own key ('tex:…') when it is
// chosen, the texture remembers that key (userData.texKey, kept by its copies), and the session state lists
// { path, slot, key } per mesh whose material uses it (child-index paths from entry.inner, like paintsave.js). On
// reload each listed material gets the texture again, sitting as it did. Stored images no saved state refers to
// are dropped.
import * as THREE from 'three';
import { idbGet, idbPut, idbDel, idbKeys, referencedGeoKeys } from './session.js';
import { gifTexture, adoptGifClone } from './gifanim.js';
import { phExtraMaps } from './polyhaven.js';

const fresh = new Set(); // keys stored in this visit (not dropped before a state refers to them)

export class TexSave {
  constructor(app) { this.app = app; }

  /** Store the chosen image file; returns its key (null: no storage — the texture then lasts this visit only). */
  async store(file, phId = null) { // (phId: a Poly Haven texture — its bump and shine images come again from there)
    const key = `tex:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    try { await idbPut(key, { blob: file, name: file.name, type: file.type, ...(phId ? { phId } : {}) }); } catch { return null; }
    fresh.add(key);
    return key;
  }

  /** The texture for a stored image: an animated GIF plays (gifanim.js), anything else a plain texture. */
  async load(rec) {
    let tex = null;
    if (/\.gif$/i.test(rec.name) || rec.type === 'image/gif') tex = await gifTexture(await rec.blob.arrayBuffer(), rec.name);
    if (!tex) {
      const url = URL.createObjectURL(rec.blob);
      try { tex = await new THREE.TextureLoader().loadAsync(url); } catch { return null; } finally { URL.revokeObjectURL(url); }
    }
    tex.name = rec.name; tex.colorSpace = THREE.SRGBColorSpace;
    if (rec.phId) tex.userData.phId = rec.phId;
    tex.anisotropy = this.app.viewer.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  /** The { path, slot, key } list of an entry's meshes with a chosen texture, for the session state. */
  list(entry) {
    const out = [];
    const walk = (o, path) => {
      if (o.isMesh && !o.userData.lookPart) {
        const base = o.userData.origMaterial ?? o.material, mats = Array.isArray(base) ? base : [base];
        mats.forEach((m, slot) => { const k = m?.map?.userData?.texKey; if (k) out.push({ path, slot, key: k }); });
      }
      o.children.forEach((c, i) => walk(c, path ? `${path}/${i}` : String(i)));
    };
    entry.inner.children.forEach((c, i) => walk(c, String(i)));
    clearTimeout(this.timer); this.timer = setTimeout(() => this.drop(), 2000);
    return out;
  }

  /** Drop stored images no saved state refers to. */
  async drop() {
    try {
      const keep = referencedGeoKeys();
      for (const k of await idbKeys()) if (String(k).startsWith('tex:') && !keep.has(k) && !fresh.has(k)) await idbDel(k);
    } catch { /* no storage */ }
  }

  /** Give an entry being restored its chosen textures back (one texture per stored image, shared materials stay shared). */
  async restore(entry, list = []) {
    if (!list?.length) return;
    const at = (path) => { let o = entry.inner; for (const i of String(path).split('/')) { o = o?.children[+i]; if (!o) break; } return o || null; };
    const texs = new Map(), made = new Map(), extras = new Map();
    for (const { path, slot = 0, key } of list) {
      const o = at(path);
      if (!o?.isMesh) continue;
      if (!texs.has(key)) { let rec = null; try { rec = await idbGet(key); } catch { /* no storage */ } texs.set(key, rec?.blob ? await this.load(rec) : null); }
      const tex = texs.get(key);
      if (!tex) continue;
      if (tex.userData.phId && !tex.userData.extra) tex.userData.extra = 1, extras.set(tex, await phExtraMaps(tex.userData.phId));
      const base = o.userData.origMaterial ?? o.material, arr = Array.isArray(base), mats = arr ? base.slice() : [base], m = mats[slot];
      if (!m || !('map' in m)) continue;
      if (!made.has(m)) made.set(m, putTexture(m, tex, key, entry, extras.get(tex)));
      mats[slot] = made.get(m);
      const nb = arr ? mats : mats[0];
      const showing = o.material === base;
      o.userData.origMaterial = nb;
      if (showing || !o.userData.look) o.material = nb;
    }
  }
}

/**
 * A copy of material m with tex as its map, sitting as the old map did (glTF / USD textures are not flipped; with
 * no old map: repeating, the colour white so the image shows as it is). Used by Replace texture and restore.
 */
export function putTexture(m, tex, key, entry, extra = null) { // (extra: { normal, arm } of a Poly Haven texture)
  const c = m.clone(), t = tex.clone();
  adoptGifClone(t); // (an animated GIF: the copy plays too)
  if (key) t.userData.texKey = key;
  const old = m.map;
  t.flipY = old ? old.flipY : !/^(glb|gltf|usd[azc]?)$/.test(entry?.formats?.[0] || '');
  if (old) { t.wrapS = old.wrapS; t.wrapT = old.wrapT; t.repeat.copy(old.repeat); t.offset.copy(old.offset); t.rotation = old.rotation; t.center.copy(old.center); t.channel = old.channel; }
  else { t.wrapS = t.wrapT = THREE.RepeatWrapping; if (c.color) c.color.set(0xffffff); }
  t.needsUpdate = true;
  c.map = t; c.needsUpdate = true;
  // a Poly Haven texture's bumps and shine, sitting as its colour does; another texture takes them away again
  const mine = (x) => x?.userData?.phId;
  if (mine(c.normalMap)) c.normalMap = null;
  if (mine(c.roughnessMap)) { c.roughnessMap = c.metalnessMap = c.aoMap = null; c.roughness = c.userData.phRough ?? c.roughness; c.metalness = c.userData.phMetal ?? c.metalness; }
  const fit = (x) => { const y = x.clone(); for (const k of ['wrapS', 'wrapT', 'rotation', 'channel', 'flipY']) y[k] = t[k]; y.repeat.copy(t.repeat); y.offset.copy(t.offset); y.center.copy(t.center); y.needsUpdate = true; return y; };
  if (extra?.normal && 'normalMap' in c) { c.normalMap = fit(extra.normal); c.normalScale?.set(1, 1); }
  if (extra?.arm && 'roughnessMap' in c) {
    c.userData.phRough = c.roughness; c.userData.phMetal = c.metalness; // (back to these without it)
    c.roughnessMap = c.aoMap = fit(extra.arm); c.metalnessMap = c.roughnessMap; c.roughness = 1; c.metalness = 1;
  }
  return c;
}
