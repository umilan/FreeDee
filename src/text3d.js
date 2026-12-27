// 3D text (toolbar → Text, object mode): a layer that is text — typed in the panel, in a Google font (via Fontsource's
// CDN: the font files as TTF, read with opentype.js), extruded to a depth with an optional bevel. Options: font and
// weight (the weights that font has), italic, size, alignment (left · centre · right), letter spacing, line height,
// depth and bevel. Its origin is its bottom centre, its back at z = 0 (face placing lays the back on a surface).
// As decal: the text becomes an image plate (the same letters drawn into a picture) projected onto the surfaces
// under it as a texture decal (decal.js) — put it on a face with face placing, then switch it on.
// Kept with the session as steps: { t3d: params, at, i, name, m } (added) and { t3dEdit: path, p } (changed) — the
// shape is built again from the params (the font comes again, the browser keeps it). Every change is one ⌘Z.
// A text whose mesh was edited (mesh edit) is a plain mesh from then on.
import * as THREE from 'three';
import opentype from '../vendor/opentype/opentype.module.js';
import { registerDecal } from './decal.js';
import { applyLooks } from './looks.js';
import { setSetting, settings } from './settings.js';
import { icon } from './icons.js';

const CDN = 'https://cdn.jsdelivr.net/fontsource/fonts';
const API = 'https://api.fontsource.org/v1/fonts';
/** Fonts offered first (Fontsource ids of Google fonts); any other Google font can be typed. */
export const FONTS = ['roboto', 'inter', 'open-sans', 'montserrat', 'poppins', 'lato', 'oswald', 'raleway', 'nunito', 'rubik', 'work-sans', 'space-grotesk',
  'bebas-neue', 'anton', 'archivo-black', 'playfair-display', 'merriweather', 'roboto-slab', 'pt-serif', 'dm-serif-display', 'abril-fatface',
  'roboto-mono', 'jetbrains-mono', 'press-start-2p', 'orbitron', 'righteous', 'lobster', 'pacifico', 'dancing-script', 'caveat', 'permanent-marker'];
export const TEXT_DEFAULTS = { text: '3D text example', font: 'roboto', weight: 700, italic: false, size: 0.3, align: 'center', spacing: 0, line: 1.2, depth: 0.05, bevel: 0, decal: false };
const MATS = new WeakMap(), PLATE_MATS = new WeakMap(), ADD_OPS = new WeakMap(); // (+ its Add step: renamed with it)
// (text mesh → its own material · its decal picture's material)
const pretty = (id) => id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** Params with defaults filled and values kept in range. */
export function textParams(p = {}) {
  const q = { ...TEXT_DEFAULTS, ...p };
  q.text = String(q.text ?? '');
  q.font = String(q.font || 'roboto').toLowerCase().trim().replace(/\s+/g, '-');
  q.weight = Math.round(THREE.MathUtils.clamp(+q.weight || 400, 100, 900) / 100) * 100;
  q.italic = !!q.italic; q.decal = !!q.decal;
  q.size = THREE.MathUtils.clamp(+q.size || 0.3, 0.005, 100);
  q.align = ['left', 'center', 'right'].includes(q.align) ? q.align : 'center';
  q.spacing = THREE.MathUtils.clamp(+q.spacing || 0, -0.5, 2);
  q.line = THREE.MathUtils.clamp(+q.line || 1.2, 0.5, 4);
  q.depth = THREE.MathUtils.clamp(+q.depth || 0, 0, 10);
  q.bevel = THREE.MathUtils.clamp(+q.bevel || 0, 0, 1);
  return q;
}
const keyOf = (p) => JSON.stringify(textParams(p));

// ------------------------------------------------------------------ fonts
let catalogue = null; // [{ id, family, weights, styles, subsets, category }]
/** Every Google font Fontsource has (fetched once; the curated list when it can't be had). */
export async function fontCatalogue() {
  if (catalogue) return catalogue;
  try {
    const r = await fetch(`${API}?type=google`);
    if (!r.ok) throw new Error(r.status);
    catalogue = (await r.json()).map((f) => ({ id: f.id, family: f.family, weights: f.weights || [400], styles: f.styles || ['normal'], subsets: f.subsets || ['latin'], category: f.category }));
  } catch { catalogue = FONTS.map((id) => ({ id, family: pretty(id), weights: [400, 700], styles: ['normal'], subsets: ['latin'] })); }
  return catalogue;
}
const infos = new Map();
/** One font's family, weights, styles and subsets. */
export async function fontInfo(id) {
  if (catalogue) { const f = catalogue.find((x) => x.id === id); if (f) return f; }
  if (!infos.has(id)) infos.set(id, fetch(`${API}/${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null)).then((f) => f && { id: f.id, family: f.family, weights: f.weights || [400], styles: f.styles || ['normal'], subsets: f.subsets || ['latin'] }).catch(() => null));
  return infos.get(id);
}
const fonts = new Map();
/** The font files for id at (the nearest) weight: [opentype Font (latin), (latin-ext)…] — letters come from the first that has them. */
export function loadFonts(id, weight, italic) {
  const key = `${id}|${weight}|${italic}`;
  if (!fonts.has(key)) fonts.set(key, (async () => {
    const info = await fontInfo(id);
    if (!info) throw new Error(`No Google font called "${pretty(id)}"`);
    const w = info.weights.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a), info.weights[0] || 400);
    const style = italic && info.styles.includes('italic') ? 'italic' : 'normal';
    const subs = ['latin', 'latin-ext'].filter((s) => info.subsets.includes(s));
    const got = await Promise.all((subs.length ? subs : [info.subsets[0]]).map(async (s) => {
      try { const r = await fetch(`${CDN}/${id}@latest/${s}-${w}-${style}.ttf`); return r.ok ? opentype.parse(await r.arrayBuffer()) : null; } catch { return null; }
    }));
    const list = got.filter(Boolean);
    if (!list.length) throw new Error(`Couldn't load the font ${info.family}`);
    return { list, family: info.family, weight: w, style };
  })().catch((e) => { fonts.delete(key); throw e; }));
  return fonts.get(key);
}

// ------------------------------------------------------------------ layout and shapes
/** The text's glyph outlines in metres (y up, first baseline at 0): [{ cmds }] and its box. */
function layout(F, p) {
  const out = [], lines = p.text.split('\n'), size = p.size;
  const box = new THREE.Box2();
  lines.forEach((line, k) => {
    const glyphs = [];
    let x = 0, prev = null;
    for (const ch of line) {
      const f = F.list.find((ff) => ff.charToGlyphIndex(ch) > 0) || F.list[0], g = f.charToGlyph(ch), s = size / f.unitsPerEm;
      if (prev && prev.f === f) x += f.getKerningValue(prev.g, g) * s;
      glyphs.push({ f, g, x });
      x += g.advanceWidth * s + p.spacing * size;
      prev = { f, g };
    }
    const w = glyphs.length ? x - p.spacing * size : 0, off = p.align === 'left' ? 0 : p.align === 'right' ? -w : -w / 2, by = -k * p.line * size;
    for (const { f, g, x: gx } of glyphs) {
      const path = g.getPath(gx + off, 0, size); // (y down)
      const cmds = path.commands.map((c) => ({ ...c, y: c.y != null ? by - c.y : undefined, y1: c.y1 != null ? by - c.y1 : undefined, y2: c.y2 != null ? by - c.y2 : undefined }));
      if (cmds.length) out.push({ cmds });
      for (const c of cmds) if (c.x != null) box.expandByPoint(new THREE.Vector2(c.x, c.y));
    }
  });
  return { glyphs: out, box };
}

/** A glyph's outlines as Shapes (solids with their holes; TrueType and CFF outlines both). */
function glyphShapes(cmds) {
  const sp = new THREE.ShapePath(), areas = [];
  let a = 0, x0 = 0, y0 = 0, px = 0, py = 0;
  for (const c of cmds) {
    if (c.type === 'M') { if (a) areas.push(a); a = 0; sp.moveTo(c.x, c.y); x0 = px = c.x; y0 = py = c.y; continue; }
    if (c.type === 'L') sp.lineTo(c.x, c.y);
    else if (c.type === 'Q') sp.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'C') sp.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Z') { a += px * y0 - x0 * py; px = x0; py = y0; continue; }
    if (c.x != null) { a += px * c.y - c.x * py; px = c.x; py = c.y; }
  }
  if (a) areas.push(a);
  const outer = areas.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
  return sp.toShapes(outer > 0); // (solids turn the way the biggest outline turns)
}

/**
 * The 3D text: extruded letters (x: 0 is the alignment's edge — left, centre or right — so it lines up with the pivot).
 * The bevel goes inward: the letters keep their outline and the whole thickness stays Depth.
 */
function solidGeometry(L, p) {
  const shapes = L.glyphs.flatMap((g) => glyphShapes(g.cmds));
  let g;
  if (!shapes.length) g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  else if (p.depth > 0) {
    const b = Math.min(p.bevel, p.depth * 0.45, p.size * 0.04); // (inward: never through the letters, never thicker than half the depth)
    g = new THREE.ExtrudeGeometry(shapes, b > 0
      ? { depth: Math.max(1e-5, p.depth - 2 * b), curveSegments: 6, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 3 }
      : { depth: p.depth, curveSegments: 6, bevelEnabled: false });
  } else g = new THREE.ShapeGeometry(shapes, 6);
  return g;
}

/** The text drawn into a picture (for As decal): the same outlines, filled with colour; and its plate's size. */
function textCanvas(L, colour) {
  const b = L.box, w = Math.max(1e-6, b.max.x - b.min.x), h = Math.max(1e-6, b.max.y - b.min.y), pad = Math.max(w, h) * 0.02;
  const k = Math.min(2048 / (w + 2 * pad), 2048 / (h + 2 * pad));
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.round((w + 2 * pad) * k)); cv.height = Math.max(2, Math.round((h + 2 * pad) * k));
  const ctx = cv.getContext('2d'), X = (x) => (x - b.min.x + pad) * k, Y = (y) => (b.max.y - y + pad) * k;
  ctx.fillStyle = colour;
  const path = new Path2D();
  for (const gl of L.glyphs) for (const c of gl.cmds) {
    if (c.type === 'M') path.moveTo(X(c.x), Y(c.y));
    else if (c.type === 'L') path.lineTo(X(c.x), Y(c.y));
    else if (c.type === 'Q') path.quadraticCurveTo(X(c.x1), Y(c.y1), X(c.x), Y(c.y));
    else if (c.type === 'C') path.bezierCurveTo(X(c.x1), Y(c.y1), X(c.x2), Y(c.y2), X(c.x), Y(c.y));
    else if (c.type === 'Z') path.closePath();
  }
  ctx.fill(path, 'nonzero');
  return { cv, w: w + 2 * pad, h: h + 2 * pad, cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2 };
}

const placeholder = () => { const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3)); g.userData.textPh = true; return g; };

/** Make a text mesh (its shape comes when its font has loaded: TextTool.ensure). */
export function makeText(params) {
  const p = textParams(params);
  const mat = new THREE.MeshStandardMaterial({ color: 0xd9d9d9, roughness: 0.6, metalness: 0 });
  const m = new THREE.Mesh(placeholder(), mat);
  m.name = (p.text.split('\n')[0] || 'Text').slice(0, 24).trim() || 'Text';
  m.userData.text = p;
  MATS.set(m, mat);
  return m;
}

/** Session replay: { t3d, at, i, name, m } — the text layer back at its place (its shape follows). */
export function replayText(p, at) {
  const par = at(p.at);
  if (!par || !p.t3d) return false;
  const m = makeText(p.t3d);
  m.name = p.name || m.name;
  if (Array.isArray(p.m)) new THREE.Matrix4().fromArray(p.m).decompose(m.position, m.quaternion, m.scale);
  ADD_OPS.set(m, p);
  par.add(m); par.children.splice(par.children.indexOf(m), 1); par.children.splice(Math.min(p.i ?? par.children.length, par.children.length), 0, m);
  return true;
}
/** Session replay: { t3dEdit: path, p } — changed text (built again). */
export function replayTextEdit(p, at) {
  const m = at(p.t3dEdit);
  if (!m?.isMesh || !m.userData.text) return false;
  m.userData.text = textParams(p.p);
  return true;
}

export class TextTool {
  constructor(app) {
    this.app = app;
    this.building = new Map(); // mesh → key being built
    this.warned = new Set();
    let t = 0;
    app.viewer.onUpdate(() => { // texts that need their shape (added, changed, undone, duplicated, restored): built
      const now = performance.now();
      if (now - t < 400) return;
      t = now;
      for (const e of app.models.entries) e.inner.traverse((o) => { if (o.isMesh && o.userData.text) this.ensure(o); });
    });
  }

  /** Whether m is a text whose shape still follows its params (not edited in mesh edit). */
  isText(m) {
    if (!m?.isMesh || !m.userData.text) return false;
    const g = m.geometry;
    if (g.userData.editVer) return false;
    return !!(g.userData.textPh || g.userData.textKey || !g.attributes.position?.count);
  }

  /** Build m's shape for its params when it doesn't have it yet. */
  async ensure(m) {
    if (!this.isText(m)) return;
    const p = textParams(m.userData.text), key = keyOf(p);
    if (m.geometry.userData.textKey === key || this.building.get(m) === key) return;
    this.building.set(m, key);
    let F;
    try { F = await loadFonts(p.font, p.weight, p.italic); } catch (err) {
      this.building.delete(m);
      if (!this.warned.has(p.font)) { this.warned.add(p.font); this.app.toast(`${err.message || err} — check the name, or the connection`, 'warn', 3200); }
      return;
    }
    if (this.building.get(m) !== key) return; // (changed meanwhile)
    this.building.delete(m);
    if (!this.isText(m) || keyOf(m.userData.text) !== key) return;
    const L = layout(F, p), old = m.geometry, e = this.app.models.entryOf(m);
    let g;
    if (p.decal) { // As decal: a plate with the letters as its picture
      if (!MATS.has(m)) MATS.set(m, m.userData.imagePlate ? new THREE.MeshStandardMaterial({ color: 0xd9d9d9, roughness: 0.6 }) : m.material); // (a duplicate: its own)
      const mat3 = MATS.get(m);
      const c = textCanvas(L, '#ffffff'); // (white: the material's colour tints it — Material panel → colour)
      const tex = new THREE.CanvasTexture(c.cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      g = new THREE.PlaneGeometry(c.w, c.h).translate(c.cx, c.cy, 0);
      const pm = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, transparent: true, alphaTest: 0.01, roughness: mat3.roughness ?? 0.8, metalness: mat3.metalness ?? 0, name: `${m.name} (text)` });
      if (mat3.color) pm.color.copy(mat3.color);
      const was = PLATE_MATS.get(m); if (was?.color) pm.color.copy(was.color); // (a colour set on the decal stays)
      const prevPlate = PLATE_MATS.get(m);
      PLATE_MATS.set(m, pm);
      m.userData.origMaterial = pm; m.material = pm;
      prevPlate?.map?.dispose(); prevPlate?.dispose();
      m.userData.imagePlate = true;
      if (e) { // the decal on (its record kept with the session)
        let rec = m.userData.decal;
        if (!rec) { rec = { decal: this.app.layerPath(e, m), depth: 0.25, on: true }; e.deleted.push(rec); registerDecal(m, rec); }
        rec.on = true;
      }
    } else {
      g = solidGeometry(L, p);
      if (m.userData.imagePlate) { // back from a decal
        if (m.userData.decal) m.userData.decal.on = false;
        this.app.decals?.update(true);
        delete m.userData.imagePlate;
        if (!MATS.has(m)) MATS.set(m, new THREE.MeshStandardMaterial({ color: 0xd9d9d9, roughness: 0.6 }));
        m.userData.origMaterial = MATS.get(m); m.material = m.userData.origMaterial;
      }
    }
    // x as laid out (the alignment's edge on the pivot), bottom at 0, back at z = 0 — both shapes on the same frame,
    // so switching to the decal keeps its place
    g.computeBoundingBox();
    g.translate(0, L.box.isEmpty() ? 0 : -L.box.min.y, g.boundingBox.isEmpty() ? 0 : -g.boundingBox.min.z);
    g.computeBoundingBox(); g.computeBoundingSphere();
    if (!p.decal) g.computeVertexNormals?.();
    g.userData.textKey = key;
    m.geometry = g;
    if (old !== g) old.dispose();
    if (e) { applyLooks(e); this.app.models.prepareObjects?.(e); }
    this.app.decals?.update(true);
    this.app.scheduleColliderRebuild?.();
    this.app.viewer.requestRender?.();
    if (this.app.tree?.selection.includes(m)) { this.app.gizmo?.sync(); this.refreshPanel(m); }
  }

  /** The panel shows the font's family and weights once known. */
  refreshPanel(m) { const el = document.querySelector('[data-txt-font-note]'); if (el) el.textContent = ''; }

  /** Add a text where Add puts shapes (the scene's origin, standing), selected; one ⌘Z. */
  async add() {
    const app = this.app;
    if (app.meshEdit) app.exitMeshEdit();
    if (!app.models.entries.length) await app.newScene();
    const tg = app.addTarget();
    if (!tg) return;
    const { e, parent } = tg;
    const m = makeText({ ...TEXT_DEFAULTS, ...(settings.textLast || {}), text: TEXT_DEFAULTS.text, decal: false });
    const taken = new Set(parent.children.map((c) => c.name));
    if (taken.has(m.name)) { let n = 2; while (taken.has(`${m.name} ${n}`)) n++; m.name = `${m.name} ${n}`; }
    parent.updateWorldMatrix(true, false);
    const local = parent.matrixWorld.clone().invert();
    local.decompose(m.position, m.quaternion, m.scale);
    const index = tg.after ? parent.children.indexOf(tg.after) + 1 : parent.children.length;
    const op = { t3d: { ...m.userData.text }, at: app.layerPath(e, parent), i: index, name: m.name, m: local.toArray().map((v) => +v.toFixed(6)) };
    ADD_OPS.set(m, op);
    const prevSel = [...app.tree.selection];
    const after = () => { app.scheduleColliderRebuild(); app.session.saveState(); app.materialsPanel?.invalidate(); app.tree.render(); app.renderDesign(); };
    const put = () => {
      parent.add(m); parent.children.splice(parent.children.indexOf(m), 1); parent.children.splice(Math.min(index, parent.children.length), 0, m);
      e.deleted.push(op);
      app.tree.setSelection([m], m);
      after();
      this.ensure(m);
    };
    const take = () => { parent.remove(m); const k = e.deleted.lastIndexOf(op); if (k >= 0) e.deleted.splice(k, 1); app.tree.setSelection(prevSel, prevSel[0] || null); after(); };
    put();
    const undo = () => { take(); app.toast('Undone: Add text', '', 900); return () => { put(); return undo; }; };
    app.pushUndo({ undo });
    app.toast('Text added — change it in the panel (Text) · face-place it with the gizmo\'s dot', '', 2400);
  }

  /** The one selected text, or null. */
  target(sel) { return sel.length === 1 && this.isText(sel[0]) ? sel[0] : null; }

  /**
   * Change m's params: live (while typing or dragging: no ⌘Z step yet) or done (one ⌘Z from where the change began).
   */
  set(m, params, label, live = false) {
    const app = this.app, e = app.models.entryOf(m);
    if (!e) return;
    const p = textParams(params);
    const from = this.live?.m === m ? this.live.from : m.userData.text;
    m.userData.text = p;
    this.ensure(m);
    if (live) { this.live = { m, from }; return; }
    this.live = null;
    if (keyOf(from) === keyOf(p)) return;
    setSetting('textLast', { font: p.font, weight: p.weight, italic: p.italic, size: p.size, align: p.align, spacing: p.spacing, line: p.line, depth: p.depth, bevel: p.bevel });
    const op = { t3dEdit: app.layerPath(e, m), p: { ...p } };
    e.deleted.push(op);
    const swap = (q, add) => {
      m.userData.text = q;
      const i = e.deleted.lastIndexOf(op);
      if (add) { if (i < 0) e.deleted.push(op); } else if (i >= 0) e.deleted.splice(i, 1);
      this.ensure(m); app.session.saveState(); app.renderSelection();
    };
    const undo = () => { swap(from, false); app.toast(`Undone: ${label}`, '', 900); return () => { swap(p, true); return undo; }; };
    app.pushUndo({ undo });
    app.session.saveState();
    if (/As decal|Font|Weight|Align|Italic/.test(label)) app.renderSelection();
  }

  panelHtml(sel) {
    const m = this.target(sel);
    if (!m) return '';
    const p = textParams(m.userData.text), app = this.app;
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const seg = (key, opts, title) => `<div class="segmented small pp-seg" role="radiogroup" aria-label="${title}">${opts.map(([v, l, t]) => `<button type="button" role="radio" aria-checked="${p[key] === v}" class="${p[key] === v ? 'active' : ''}" data-txs="${key}" data-v="${v}" title="${t}">${l}</button>`).join('')}</div>`;
    const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
    const wn = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' };
    const known = this.fontWeights?.[p.font];
    const slider = (key, label, min, max, step, unit, title) => `<div class="row txt-row"><label for="txt-${key}" title="${title}">${label}</label>${app.sliderField(`txt-${key}`, { min, max, step, value: p[key], def: TEXT_DEFAULTS[key], unit, attrs: `data-txr="${key}"` })}</div>`;
    return `<div class="divider"></div><div class="section-title" title="3D text: typed here, in a Google font. Every change is one ⌘Z">Text</div>
      <textarea class="txt-input" data-txt="text" rows="${Math.min(6, Math.max(2, p.text.split('\n').length))}" spellcheck="false" aria-label="Text" title="The text — Enter: a new line">${esc(p.text)}</textarea>
      <div class="row txt-row"><label title="Google fonts (Fontsource): click to pick one — type to search all of them">Font</label>
        <span class="txt-font"><button type="button" class="txt-font-btn" data-txt-font aria-haspopup="listbox" aria-expanded="false" title="Pick a Google font">${esc(catalogue?.find((f) => f.id === p.font)?.family || pretty(p.font))}${icon('chevron')}</button></span></div>
      <div class="txt-font-pop" data-txt-font-pop hidden><input type="search" class="txt-font-search" placeholder="Search Google fonts…" spellcheck="false" autocomplete="off" aria-label="Search fonts"><div class="txt-font-list" role="listbox" aria-label="Fonts"></div></div>
      <div class="row txt-row"><label for="txt-weight" title="How heavy the letters are — the weights this font has">Weight</label>
        <span class="txt-weight"><select id="txt-weight" data-txt="weight">${weights.filter((w) => !known || known.includes(w)).map((w) => `<option value="${w}"${w === p.weight ? ' selected' : ''} title="${w}">${wn[w]}</option>`).join('')}</select>
        <button type="button" class="icon-btn txt-italic${p.italic ? ' active' : ''}" data-txt-italic aria-pressed="${p.italic}" title="Italic (when the font has it)"><i>I</i></button></span></div>
      <div class="row txt-row"><label title="Where the lines line up">Align</label>${seg('align', [['left', 'Left', 'Lines start on the left'], ['center', 'Centre', 'Lines centred'], ['right', 'Right', 'Lines end on the right']], 'Alignment')}</div>
      ${slider('size', 'Size', 0.02, 3, 0.01, 'm', 'The letters\' size (the font size, in metres). Shift: 5% steps')}
      ${slider('spacing', 'Letter spacing', -0.2, 1, 0.01, 'em', 'Space added between letters, as a share of the size (0: the font\'s own)')}
      ${slider('line', 'Line height', 0.6, 3, 0.05, '×', 'Distance between lines, as a multiple of the size')}
      ${p.decal ? '' : `${slider('depth', 'Depth', 0, 1, 0.005, 'm', 'How thick the letters are (0: flat)')}
      ${slider('bevel', 'Bevel', 0, 0.05, 0.001, 'm', 'Rounded front and back edges (0: sharp)')}`}
      <div class="row txt-row"><label for="txt-decal" title="The text becomes a texture decal: drawn as a picture and projected onto the surfaces under it, like a sticker. Lay it on a face first (drag the gizmo's centre dot onto the surface: face placing)">As decal (on the surface)</label><input id="txt-decal" type="checkbox" data-txt-decal ${p.decal ? 'checked' : ''}></div>
      ${p.decal ? '<p class="muted txt-tip">The letters are projected onto the surface under them — move, turn or size the text and they follow. Decal below: its depth and which layers it lies on.</p>' : '<p class="muted txt-tip">Tip: drag the gizmo\'s centre dot onto a face to lay the text on it, then switch on As decal to print it onto that surface.</p>'}
      <p class="muted txt-note" data-txt-font-note></p>`;
  }

  bindPanel(el, sel) {
    const m = this.target(sel);
    if (!m) return;
    const app = this.app, cur = () => textParams(m.userData.text);
    const ta = el.querySelector('[data-txt=text]');
    if (ta) {
      ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') ta.blur(); }); // (typing is not shortcuts; Esc: back to them)
      ta.addEventListener('input', () => { ta.rows = Math.min(6, Math.max(2, ta.value.split('\n').length)); this.set(m, { ...cur(), text: ta.value }, 'Text', true); });
      ta.addEventListener('change', () => {
        this.set(m, { ...cur(), text: ta.value }, 'Text');
        const first = ta.value.split('\n')[0].slice(0, 24).trim();
        if (first && /^(Text|3D text example)( \d+)?$/.test(m.name)) { m.name = first; const op = ADD_OPS.get(m); if (op) op.name = first; app.session.saveState(); app.tree.render(); } // (named after what it says, until renamed)
      });
    }
    const fbtn = el.querySelector('[data-txt-font]'), pop = el.querySelector('[data-txt-font-pop]');
    if (fbtn && pop) {
      const search = pop.querySelector('input'), listEl = pop.querySelector('.txt-font-list');
      let all = null, shown = [], hi = 0;
      const pick = (f) => {
        if (!f) return;
        (this.fontWeights ||= {})[f.id] = f.weights;
        close();
        if (f.id !== cur().font) this.set(m, { ...cur(), font: f.id }, 'Font');
      };
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        const fav = new Set(FONTS), list = all || FONTS.map((id) => ({ id, family: pretty(id), weights: [400, 700], category: '' }));
        const hits = q ? list.filter((f) => f.family.toLowerCase().includes(q)).sort((a, b) => (b.family.toLowerCase().startsWith(q) - a.family.toLowerCase().startsWith(q)) || (fav.has(b.id) - fav.has(a.id)))
          : [...FONTS.map((id) => list.find((f) => f.id === id)).filter(Boolean), ...list.filter((f) => !fav.has(f.id))];
        shown = hits.slice(0, 300); hi = Math.min(hi, Math.max(0, shown.length - 1));
        const now = cur().font;
        listEl.innerHTML = shown.length ? shown.map((f, k) => `<button type="button" role="option" class="txt-font-item${k === hi ? ' hi' : ''}${f.id === now ? ' on' : ''}" data-k="${k}" aria-selected="${f.id === now}"><span>${f.family.replace(/</g, '&lt;')}</span><span class="muted">${f.category || ''}</span></button>`).join('')
          + (hits.length > shown.length ? `<div class="muted txt-font-more">${hits.length - shown.length} more — type to narrow</div>` : '')
          : `<div class="muted txt-font-more">${all ? 'No Google font matches' : 'Loading the font list…'}</div>`;
        if (!q && !all) listEl.insertAdjacentHTML('beforeend', '<div class="muted txt-font-more">Loading all Google fonts…</div>');
      };
      const outside = (e) => { if (!pop.contains(e.target) && !fbtn.contains(e.target)) close(); };
      const close = () => { pop.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); };
      const open = () => {
        pop.hidden = false; fbtn.setAttribute('aria-expanded', 'true'); search.value = ''; hi = 0; draw();
        listEl.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
        search.focus();
        document.addEventListener('pointerdown', outside, true);
        fontCatalogue().then((list) => { all = list; if (!pop.hidden) draw(); });
      };
      fbtn.onclick = () => (pop.hidden ? open() : close());
      search.addEventListener('input', () => { hi = 0; draw(); listEl.scrollTop = 0; });
      search.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { close(); fbtn.focus(); }
        else if (e.key === 'Enter') { e.preventDefault(); pick(shown[hi]); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); hi = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1)));
          listEl.querySelectorAll('.txt-font-item').forEach((b) => b.classList.toggle('hi', +b.dataset.k === hi));
          listEl.querySelector('.hi')?.scrollIntoView({ block: 'nearest' });
        }
      });
      listEl.addEventListener('click', (e) => { const b = e.target.closest('.txt-font-item'); if (b) pick(shown[+b.dataset.k]); });
      fontInfo(cur().font).then((f) => { if (f && !(this.fontWeights ||= {})[f.id]) { this.fontWeights[f.id] = f.weights; app.renderSelection(); } });
    }
    el.querySelector('[data-txt=weight]')?.addEventListener('change', (e) => this.set(m, { ...cur(), weight: +e.target.value }, 'Weight'));
    const it = el.querySelector('[data-txt-italic]');
    if (it) it.onclick = () => this.set(m, { ...cur(), italic: !cur().italic }, 'Italic');
    el.querySelectorAll('[data-txs]').forEach((b) => { b.onclick = () => { if (cur()[b.dataset.txs] !== b.dataset.v) this.set(m, { ...cur(), [b.dataset.txs]: b.dataset.v }, 'Align'); }; });
    el.querySelectorAll('input[type=range][data-txr]').forEach((r) => {
      const key = r.dataset.txr;
      app.bindSliderField(el, `txt-${key}`, (v) => this.set(m, { ...cur(), [key]: v }, key, true));
      r.addEventListener('change', () => this.set(m, { ...cur(), [key]: +r.value }, { size: 'Text size', spacing: 'Letter spacing', line: 'Line height', depth: 'Text depth', bevel: 'Text bevel' }[key]));
    });
    const dc = el.querySelector('[data-txt-decal]');
    if (dc) dc.onchange = () => this.set(m, { ...cur(), decal: dc.checked }, dc.checked ? 'As decal' : 'As decal off');
  }
}
