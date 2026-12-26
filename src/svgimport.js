// SVG import, two ways (asked when an .svg is opened, unless Settings → Loading → SVG files says which):
// - Shapes: every filled path becomes flat geometry in its own colour (strokes become thin outlines), standing
//   upright like an image plate, the longer side 1 m — double-click into mesh edit, select its faces and Extrude.
//   Each shape without holes is one face (an n-gon), so a click selects the whole letter or part.
// - Decal: the drawing is rendered sharp (2048 px on its longer side, transparent background) into an image plate —
//   Object panel → Decal projects it onto the surfaces under it, and Bake to paint layer makes it texture.
import * as THREE from 'three';
import { settings, setSetting } from './settings.js';

let chooser = null, restoring = () => false;
/** The app's question (returns 'shapes', 'decal' or null for cancelled), and whether a session is being restored. */
export function setSvgChooser(fn, isRestoring) { chooser = fn; if (isRestoring) restoring = isRestoring; }

// how each SVG came in (by its name and contents): a reload brings it back the same way without asking
const CHOICES_KEY = '3dwalk.svgImports';
const MAX_CHOICES = 300;
const choices = () => { try { return JSON.parse(localStorage.getItem(CHOICES_KEY) || '{}'); } catch { return {}; } };
function remember(key, how) {
  const c = choices();
  delete c[key]; c[key] = how; // (the newest last: the oldest go first when there are too many)
  const keys = Object.keys(c);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHOICES))) delete c[k];
  try { localStorage.setItem(CHOICES_KEY, JSON.stringify(c)); } catch { /* full */ }
}
/** A short fingerprint of the file: its name, size and a hash of its text. */
function svgKey(name, text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `${name}|${text.length}|${(h >>> 0).toString(36)}`;
}

/**
 * Parse an .svg file (buffer) the way the user picks; returns a loader result or throws when cancelled. Restoring
 * the session: the way it came in last time (whatever Settings say now).
 */
export async function parseSvg(name, buffer, platefromCanvas) {
  const text = new TextDecoder().decode(buffer), key = svgKey(name, text);
  let how = restoring() ? choices()[key] : null;
  if (how !== 'shapes' && how !== 'decal') how = settings.svgImport;
  if (how !== 'shapes' && how !== 'decal') how = chooser ? await chooser(name) : 'shapes';
  if (!how) { const e = new Error('Cancelled'); e.name = 'AbortError'; throw e; }
  remember(key, how);
  return how === 'decal' ? svgPlate(name, text, platefromCanvas) : svgShapes(name, text);
}

/** The drawing as flat shapes: a group with a mesh per path (fill) and per stroked path (outline). */
async function svgShapes(name, text) {
  const { SVGLoader } = await import('three/addons/loaders/SVGLoader.js');
  const data = new SVGLoader().parse(text);
  const parts = [];
  data.paths.forEach((path, i) => {
    const st = path.userData?.style || {};
    const fill = st.fill !== undefined && st.fill !== 'none' && st.fill !== 'transparent';
    const color = path.color ? path.color.clone() : new THREE.Color(0x222222);
    if (fill) {
      const shapes = SVGLoader.createShapes(path);
      if (shapes.length) parts.push({ geom: new THREE.ShapeGeometry(shapes, 12), color, opacity: (st.fillOpacity ?? 1) * (st.opacity ?? 1), shapes, name: path.userData?.node?.id || `Shape ${parts.length + 1}`, i });
    }
    if (st.stroke && st.stroke !== 'none') {
      const sc = new THREE.Color().setStyle(st.stroke);
      const geoms = [];
      for (const sub of path.subPaths) {
        const g = SVGLoader.pointsToStroke(sub.getPoints(), st);
        if (g) geoms.push(g);
      }
      if (geoms.length) parts.push({ geom: merge(geoms), color: sc, opacity: (st.strokeOpacity ?? 1) * (st.opacity ?? 1), name: `${path.userData?.node?.id || `Shape ${parts.length + 1}`} outline`, i });
    }
  });
  if (!parts.length) throw new Error('This SVG has no shapes (filled or stroked paths) to import');
  // size: the longer side 1 m, standing on its bottom edge, centred; SVG's y runs down: flipped
  const box = new THREE.Box3();
  for (const p of parts) { p.geom.computeBoundingBox(); box.union(p.geom.boundingBox); }
  const size = box.getSize(new THREE.Vector3()), k = 1 / Math.max(size.x, size.y, 1e-9);
  const cx = (box.min.x + box.max.x) / 2, by = box.max.y;
  const group = new THREE.Group();
  group.name = name.split(/[\\/]/).pop();
  parts.forEach((p, n) => {
    const g = p.geom;
    g.translate(-cx, -by, 0); g.scale(k, -k, 1);
    g.translate(0, 0, n * 2e-4); // (later paths a hair in front: no flicker where they overlap)
    flipWinding(g); // (the y flip turned the faces over)
    g.deleteAttribute('normal'); g.computeVertexNormals();
    if (p.shapes) { const ngons = shapeNgons(p.shapes); if (ngons.length) g.userData.ngons = ngons; }
    const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.8, metalness: 0, side: THREE.DoubleSide, transparent: p.opacity < 1, opacity: p.opacity, name: `#${p.color.getHexString()}` });
    const m = new THREE.Mesh(g, mat);
    m.name = p.name;
    group.add(m);
  });
  return { object: group, meta: { upAxis: 'Y', unitHint: 'm' } };
}

/** The faces (n-gons) of ShapeGeometry's shapes without holes, by vertex number, in the triangles' turn. */
function shapeNgons(shapes) {
  const out = [];
  let base = 0;
  for (const s of shapes) {
    const pts = s.extractPoints(12);
    let shape = pts.shape;
    if (shape.length > 1 && shape[0].equals(shape[shape.length - 1])) shape = shape.slice(0, -1);
    const holes = pts.holes.map((h) => (h.length > 1 && h[0].equals(h[h.length - 1]) ? h.slice(0, -1) : h));
    const n = shape.length + holes.reduce((a, h) => a + h.length, 0);
    if (!holes.length && shape.length >= 4) {
      // (ShapeGeometry stores each outline clockwise; after the y flip that runs the way of the triangles)
      const ids = shape.map((_, i) => base + i);
      out.push(ids.length, ...ids);
    }
    base += n;
  }
  return out;
}

function flipWinding(g) {
  const I = g.index;
  if (I) { for (let i = 0; i + 2 < I.count; i += 3) { const b = I.getX(i + 1); I.setX(i + 1, I.getX(i + 2)); I.setX(i + 2, b); } I.needsUpdate = true; return; }
  const P = g.attributes.position;
  for (let i = 0; i + 2 < P.count; i += 3) { const x = P.getX(i + 1), y = P.getY(i + 1), z = P.getZ(i + 1); P.setXYZ(i + 1, P.getX(i + 2), P.getY(i + 2), P.getZ(i + 2)); P.setXYZ(i + 2, x, y, z); }
}

/** Stroke geometries (non-indexed position + uv + normal) as one. */
function merge(geoms) {
  const pos = [];
  for (const g of geoms) pos.push(...g.attributes.position.array);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const n = pos.length / 3, idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  out.setIndex(new THREE.BufferAttribute(idx, 1)); // (indexed, as mesh edit wants)
  return out;
}

/** The drawing rendered into an image plate (transparent background), for decals. */
async function svgPlate(name, text, platefromCanvas) {
  const blob = new Blob([text], { type: 'image/svg+xml' }), url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth, h = img.naturalHeight;
    if (!(w > 0 && h > 0)) { // no width / height: from its viewBox
      const vb = /viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(text);
      w = vb ? +vb[1] : 1024; h = vb ? +vb[2] : 1024;
    }
    const k = 2048 / Math.max(w, h), cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return platefromCanvas(name, cv, true);
  } finally { URL.revokeObjectURL(url); }
}

/** The question: a small dialog over the app (Remember sets Settings → Loading → SVG files). */
export function askSvg(name) {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'modal svg-ask';
    box.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="svg-ask-title">
      <div class="modal-title" id="svg-ask-title">Import ${name.split(/[\\/]/).pop().replace(/[<>&"]/g, '')}</div>
      <p class="modal-text">How should the drawing come in?</p>
      <div class="svg-ask-opts">
        <button type="button" class="svg-opt" data-svg="shapes"><b>Shapes</b><span>Flat geometry in its colours — select its faces in mesh edit and Extrude</span></button>
        <button type="button" class="svg-opt" data-svg="decal"><b>Decal</b><span>An image plate — Object panel → Decal puts it on surfaces, Bake makes it texture</span></button>
      </div>
      <label class="modal-check"><input type="checkbox" class="svg-remember"> Don't ask again <span class="muted">(Settings → Loading)</span></label>
      <div class="modal-actions"><button type="button" class="btn" data-svg="">Cancel</button></div>
    </div>`;
    document.body.appendChild(box);
    const done = (v) => {
      if (v && box.querySelector('.svg-remember').checked) setSetting('svgImport', v);
      box.remove(); removeEventListener('keydown', key, true); resolve(v || null);
    };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
    addEventListener('keydown', key, true);
    for (const b of box.querySelectorAll('[data-svg]')) b.onclick = () => done(b.dataset.svg);
    box.onclick = (e) => { if (e.target === box) done(null); };
    box.querySelector('[data-svg="shapes"]').focus();
  });
}
