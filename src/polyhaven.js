// Poly Haven (polyhaven.com): free CC0 textures — no account, no key, free for any use, no credit needed. Used by
// the Library's Materials and Textures (libhub.js):
// - a material: the full set (colour, normal, and the ARM image: ambient occlusion, roughness, metalness in its
//   red, green and blue — just how three.js reads them) as a library material 'ph:<id>' — a 'copy' look like the
//   app's own (matlib.js), so it is kept with the session (by its id: the images come again from Poly Haven, the
//   browser keeps them) and one ⌘Z. The material is there at once in plain white; its images follow when loaded.
// - a texture: the colour image as a file (Replace texture: stored with the session like a chosen image), with its
//   normal and ARM images on the same material (phExtraMaps; fetched again on reload by the texture's Poly Haven id).
import * as THREE from 'three';
import { settings } from './settings.js';

const API = 'https://api.polyhaven.com';
let list = null; // the catalogue: [{ id, name, tags, categories, dims (mm), downloads, thumb }], most downloaded first

/** The textures Poly Haven has (fetched once). */
export async function phCatalogue() {
  if (list) return list;
  const r = await fetch(`${API}/assets?t=textures`);
  if (!r.ok) throw new Error(`Poly Haven is not answering (${r.status})`);
  const j = await r.json();
  list = Object.entries(j).map(([id, a]) => ({
    id, name: a.name || id, tags: a.tags || [], categories: a.categories || [], dims: a.dimensions || null,
    downloads: a.download_count || 0, thumb: a.thumbnail_url || `https://cdn.polyhaven.com/asset_img/thumbs/${id}.png?width=256&height=256`,
  })).sort((a, b) => b.downloads - a.downloads);
  return list;
}

const files = new Map();
/** The URLs of a texture's images at resolution res ('1k', '2k', '4k'): { color, normal, arm }. */
export async function phFiles(id, res = settings.libTexRes || '1k') {
  if (!files.has(id)) files.set(id, fetch(`${API}/files/${encodeURIComponent(id)}`).then((r) => { if (!r.ok) throw new Error(`Poly Haven: no files for ${id} (${r.status})`); return r.json(); }));
  let j;
  try { j = await files.get(id); } catch (e) { files.delete(id); throw e; }
  const url = (k) => { const e = j[k]; if (!e) return null; const at = e[res] || e['1k'] || Object.values(e)[0]; return at?.jpg?.url || at?.png?.url || null; };
  return { color: url('Diffuse'), normal: url('nor_gl'), arm: url('arm') };
}

/** The colour image of texture id as a File (for Replace texture). */
export async function phColorFile(id, name) {
  const { color } = await phFiles(id);
  if (!color) throw new Error('This texture has no colour image');
  const r = await fetch(color);
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const blob = await r.blob();
  return new File([blob], `${(name || id).replace(/[\\/:*?"<>|]+/g, ' ')} (Poly Haven).jpg`, { type: blob.type || 'image/jpeg' });
}

const EXTRA = new Map();
/**
 * The bump and shine images of texture id ({ normal, arm } loaded textures; a missing one null), for Library →
 * Textures: they go with its colour image (texsave.js putTexture), so the texture looks like the material.
 */
export function phExtraMaps(id) {
  if (!EXTRA.has(id)) EXTRA.set(id, (async () => {
    const urls = await phFiles(id), out = {};
    await Promise.all(['normal', 'arm'].map(async (k) => {
      out[k] = urls[k] ? await new THREE.TextureLoader().loadAsync(urls[k]).catch(() => null) : null;
      if (out[k]) { out[k].userData.phId = id; out[k].anisotropy = 8; }
    }));
    return out;
  })().catch((e) => { EXTRA.delete(id); console.warn('Poly Haven maps', id, e); return {}; }));
  return EXTRA.get(id);
}

const pretty = (id) => id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
let redraw = () => {};
/** What to call when a material's images have come (the view draws again). */
export function setPhRedraw(fn) { redraw = fn; }

// the stand-in images until the real ones come: white colour, a flat normal, ARM = no shadow, rough, not metal
const BLANK = { color: [255, 255, 255], normal: [128, 128, 255], arm: [255, 255, 0] };
function blankTexture(kind) {
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), g = c.getContext('2d');
  g.fillStyle = `rgb(${BLANK[kind].join(',')})`; g.fillRect(0, 0, 1, 1);
  const t = new THREE.Texture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (kind === 'color') t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

const MATS = new Map();
/** Library material 'ph:<id>' (one, shared; its copies share its textures, so they get the images too). */
export function phMaterial(id) {
  if (MATS.has(id)) return MATS.get(id);
  const name = list?.find((a) => a.id === id)?.name || pretty(id);
  const t = { color: blankTexture('color'), normal: blankTexture('normal'), arm: blankTexture('arm') };
  const m = new THREE.MeshStandardMaterial({ name, color: 0xffffff, roughness: 1, metalness: 1, map: t.color, normalMap: t.normal, roughnessMap: t.arm, metalnessMap: t.arm, aoMap: t.arm });
  m.userData.libId = `ph:${id}`;
  MATS.set(id, m);
  (async () => {
    const urls = await phFiles(id);
    const loader = new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY' });
    await Promise.all(Object.entries(t).map(async ([k, tex]) => {
      if (!urls[k]) { if (k === 'arm') { m.metalness = 0; m.roughness = 0.8; } return; }
      const img = await loader.loadAsync(urls[k]);
      tex.source = new THREE.TextureSource(img); // (a new source: the stand-in's 1 px storage is not reused)
      tex.flipY = false; // (flipped as it was read: ImageBitmap)
      tex.needsUpdate = true;
    }));
    m.needsUpdate = true;
    redraw();
  })().catch((e) => { console.warn('Poly Haven material', id, e); redraw(e); });
  return m;
}

const SRC = new Map();
/** A stand-in "object" for a 'copy' look whose source is Poly Haven material id (as matlib.js's libSource). */
export function phSource(id) {
  if (!SRC.has(id)) { const m = phMaterial(id); SRC.set(id, { isLib: true, libId: `ph:${id}`, name: `${m.name} (Poly Haven)`, type: 'Library', userData: {}, material: m, parent: null }); }
  return SRC.get(id);
}
