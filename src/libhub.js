// Library (left panel tab), its sources — a switch on top: Models (Sketchfab, library.js) · Materials and Textures
// (Poly Haven, polyhaven.js: CC0) · Icons (Iconify, iconify.js). Every card has + (Apply / Add) and can be dragged:
// - a material: onto an object in the view, or + for the selection — the whole material (colour, bumps,
//   roughness), kept with the session, one ⌘Z;
// - a texture: the same, but only the colour image (the object keeps its own shine);
// - an icon: onto the ground in the view, or + where the view looks — it opens as an SVG (Shapes or Decal).
import { icon } from './icons.js';
import { settings, setSetting } from './settings.js';
import { Library } from './library.js';
import { phCatalogue, phSource, phColorFile, setPhRedraw } from './polyhaven.js';
import { ICON_STYLES, iconSearch, iconThumb, iconFile } from './iconify.js';

const SOURCES = [['models', 'Models', 'Sketchfab: downloadable 3D models'], ['materials', 'Materials', 'Poly Haven: whole materials (colour, bumps, shine) — CC0, free for any use'], ['textures', 'Textures', 'Poly Haven: colour images, for the material an object already has — CC0'], ['icons', 'Icons', 'Iconify: 200,000+ free icons and emoji, as SVG']];
const CATS = [['', 'All'], ['wood', 'Wood'], ['floor', 'Floor'], ['wall', 'Wall'], ['brick', 'Brick'], ['concrete', 'Concrete'], ['rock', 'Rock'], ['tiles', 'Tiles'], ['metal', 'Metal'], ['fabric', 'Fabric'], ['terrain', 'Ground'], ['roofing', 'Roof']];
const RES = ['1k', '2k', '4k'];
const MIME = 'application/x-freedee-asset';
const PAGE = 36;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export class LibraryHub {
  constructor(app, el) {
    this.app = app; this.el = el;
    el.innerHTML = `<div class="segmented small lib-src" role="tablist" aria-label="Library source">${SOURCES.map(([k, t, tip]) => `<button type="button" role="tab" data-src="${k}" title="${esc(tip)}">${t}</button>`).join('')}</div>
      ${SOURCES.map(([k]) => `<div class="lib-pane" data-pane="${k}" hidden></div>`).join('')}`;
    const pane = (k) => el.querySelector(`[data-pane="${k}"]`);
    this.panes = { models: new Library(app, pane('models')), materials: new PhPane(this, pane('materials'), 'materials'), textures: new PhPane(this, pane('textures'), 'textures'), icons: new IconPane(this, pane('icons')) };
    el.querySelector('.lib-src').onclick = (e) => { const b = e.target.closest('[data-src]'); if (b) { setSetting('libSource', b.dataset.src); this.shown(); } };
    setPhRedraw((err) => { app.viewer.requestRender?.(); if (err) app.toast('Poly Haven: the material images did not load — check the connection', 'warn', 3000); });
    this.bindDrop();
  }

  get source() { return this.panes[settings.libSource] ? settings.libSource : 'models'; }

  /** The tab (or a source) was opened. */
  shown() {
    const s = this.source;
    for (const b of this.el.querySelectorAll('.lib-src [data-src]')) { const on = b.dataset.src === s; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); }
    for (const p of this.el.querySelectorAll('.lib-pane')) p.hidden = p.dataset.pane !== s;
    this.panes[s].shown();
  }

  /** The objects a material / texture goes on: the one dropped on, else the selection. */
  targets(at) {
    const app = this.app;
    if (at) {
      const hit = app.pick(at, { select: false });
      const o = hit?.object && !hit.object.userData?.measurePart ? app.tree.pickTarget(hit.object) : null;
      if (!o) { app.toast('Drop it on an object', '', 1400); return null; }
      return [o];
    }
    const sel = app.tree.selection.length ? app.tree.selection : [app.tree.selected].filter(Boolean);
    if (!sel.length) { app.toast('Select an object first — or drag the card onto one', '', 2000); return null; }
    return sel;
  }

  /** Put asset { kind, id, name } in the scene (at: the screen point it was dropped on; null: + was pressed). */
  async use(a, at = null) {
    const app = this.app;
    try {
      if (a.kind === 'materials') {
        const t = this.targets(at); if (!t) return;
        app.applyPickedMaterial(phSource(a.id), app.matTargets(t));
      } else if (a.kind === 'textures') {
        const t = this.targets(at); if (!t) return;
        app.toast(`Downloading ${a.name}…`, '', 1500);
        await app.useTextureFile(app.matTargets(t), await phColorFile(a.id, a.name), { own: true, phId: a.id }); // (with its normal and ARM images)
      } else if (a.kind === 'icons') {
        const files = [{ path: '', file: await iconFile(a.id) }];
        files[0].path = files[0].file.name;
        const place = at ? this.panes.models.groundAt(at.x, at.y) : null;
        if (app.models.entries.length) await app.loadFiles(files, { keep: true, place }); else await app.openFiles(files);
      }
    } catch (err) {
      console.error(err);
      app.toast(err.message || String(err), 'error', 4000);
    }
  }

  /** Cards dropped on the view (before the app's own file drop, which would take a card for a link). */
  bindDrop() {
    const cv = this.app.viewer.renderer.domElement;
    const ours = (e) => [...(e.dataTransfer?.types || [])].includes(MIME);
    const overView = (e) => { const r = cv.getBoundingClientRect(), el = document.elementFromPoint(e.clientX, e.clientY); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && (el === cv || cv.contains(el)); };
    for (const t of ['dragenter', 'dragover']) window.addEventListener(t, (e) => {
      if (!ours(e)) return;
      e.stopImmediatePropagation(); e.preventDefault();
      e.dataTransfer.dropEffect = overView(e) ? 'copy' : 'none';
    }, true);
    window.addEventListener('drop', (e) => {
      if (!ours(e)) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (!overView(e)) return;
      try { this.use(JSON.parse(e.dataTransfer.getData(MIME)), { x: e.clientX, y: e.clientY }); } catch { /* not ours after all */ }
    }, true);
  }
}

/** A grid of cards: + uses one, dragging carries it (cards: [{ id, name, thumb, meta, tip, link, light }]). */
function gridHtml(kind, cards, addTip) {
  const drag = !document.body.classList.contains('tablet');
  return cards.map((c) => `<div class="lib-card" data-kind="${kind}" data-id="${esc(c.id)}" data-name="${esc(c.name)}" draggable="${drag}" title="${esc(c.tip || c.name)}${drag ? `\nDrag onto ${kind === 'icons' ? 'the view' : 'an object'}` : ''}">
      <div class="lib-thumb${c.light ? ' light' : ''}"><img src="${esc(c.thumb)}" alt="" loading="lazy" draggable="false">
        <button type="button" class="lib-add icon-btn sm" data-use title="${esc(addTip)}" aria-label="${esc(addTip)}: ${esc(c.name)}">${icon('plus')}</button>
        ${c.link ? `<a class="lib-open icon-btn sm" href="${esc(c.link)}" target="_blank" rel="noopener" title="Open on the site" aria-label="Open on the site" draggable="false">${icon('external')}</a>` : ''}
      </div>
      <div class="lib-name">${esc(c.name)}</div>${c.meta ? `<div class="lib-meta muted">${esc(c.meta)}</div>` : ''}
    </div>`).join('');
}

/** Cards' + and drag, for a pane. */
function bindGrid(hub, grid) {
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('[data-use]'), c = b?.closest('.lib-card');
    if (c) { e.preventDefault(); hub.use({ kind: c.dataset.kind, id: c.dataset.id, name: c.dataset.name }); }
  });
  grid.addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('.lib-card');
    if (!c) return;
    e.dataTransfer.setData(MIME, JSON.stringify({ kind: c.dataset.kind, id: c.dataset.id, name: c.dataset.name }));
    e.dataTransfer.effectAllowed = 'copy';
  });
}

/** Poly Haven: Materials (whole material) or Textures (colour image). */
class PhPane {
  constructor(hub, el, kind) {
    this.hub = hub; this.el = el; this.kind = kind; this.n = PAGE;
    el.innerHTML = `<form class="lib-search" role="search"><input type="search" placeholder="Search ${kind}…" aria-label="Search Poly Haven ${kind}" enterkeyhint="search"></form>
      <div class="lib-chips" role="radiogroup" aria-label="Kind">${CATS.map(([k, t]) => `<button type="button" class="chip" data-cat="${k}">${t}</button>`).join('')}</div>
      <div class="lib-filter"><span class="muted lib-res-label">Image size</span><div class="segmented small" role="radiogroup" aria-label="Image size" title="The images' size: 1k loads fast, 4k is sharp up close (applies to what is used from now on)">${RES.map((r) => `<button type="button" data-res="${r}">${r}</button>`).join('')}</div></div>
      <div class="lib-status muted"></div><div class="lib-grid"></div><div class="lib-more" hidden><button type="button" class="btn small">More</button></div>`;
    this.input = el.querySelector('input'); this.grid = el.querySelector('.lib-grid'); this.status = el.querySelector('.lib-status'); this.moreRow = el.querySelector('.lib-more');
    el.querySelector('form').onsubmit = (e) => { e.preventDefault(); this.n = PAGE; this.render(); };
    this.input.addEventListener('input', () => { this.n = PAGE; this.render(); });
    this.input.addEventListener('keydown', (e) => { if (!(e.altKey && /^(Digit|Numpad)[1-9]$/.test(e.code))) e.stopPropagation(); });
    el.querySelector('.lib-chips').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (b) { this.cat = b.dataset.cat; this.n = PAGE; this.render(); } };
    el.querySelector('.lib-filter').onclick = (e) => { const b = e.target.closest('[data-res]'); if (b) { setSetting('libTexRes', b.dataset.res); this.render(); } };
    this.moreRow.querySelector('button').onclick = () => { this.n += PAGE; this.render(); };
    this.cat = '';
    bindGrid(hub, this.grid);
  }

  async shown() {
    if (!this.list) {
      this.status.textContent = 'Loading Poly Haven…';
      try { this.list = await phCatalogue(); } catch (e) { this.status.textContent = navigator.onLine === false ? 'Offline — the Library needs the internet.' : e.message; return; }
    }
    this.render();
  }

  render() {
    for (const b of this.el.querySelectorAll('[data-cat]')) b.classList.toggle('active', b.dataset.cat === this.cat);
    for (const b of this.el.querySelectorAll('[data-res]')) b.classList.toggle('active', b.dataset.res === (settings.libTexRes || '1k'));
    if (!this.list) return;
    const words = this.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = this.list.filter((a) => (!this.cat || a.categories.includes(this.cat)) && words.every((w) => a.name.toLowerCase().includes(w) || a.tags.some((t) => t.includes(w)) || a.categories.some((c) => c.includes(w))));
    const m = (d) => (d >= 1000 ? `${+(d / 1000).toFixed(1)} m` : `${Math.round(d / 10)} cm`);
    this.status.innerHTML = found.length ? `${found.length} ${this.kind} · <a href="https://polyhaven.com" target="_blank" rel="noopener">Poly Haven</a>, CC0: free for any use` : 'Nothing found.';
    const tip = this.kind === 'materials' ? 'Use on the selection' : 'Use as the selection\'s texture';
    this.grid.innerHTML = gridHtml(this.kind, found.slice(0, this.n).map((a) => ({ id: a.id, name: a.name, thumb: a.thumb, link: `https://polyhaven.com/a/${a.id}`, meta: a.dims ? `${m(a.dims[0])} × ${m(a.dims[1])}` : '', tip: `${a.name} — ${a.categories.slice(0, 4).join(', ')}${a.dims ? `\nThe image covers ${m(a.dims[0])} × ${m(a.dims[1])}` : ''}` })), tip);
    this.moreRow.hidden = found.length <= this.n;
  }
}

/** Iconify: icons and emoji as SVG. */
class IconPane {
  constructor(hub, el) {
    this.hub = hub; this.el = el;
    el.innerHTML = `<form class="lib-search" role="search"><input type="search" placeholder="Search icons…" aria-label="Search icons" enterkeyhint="search"></form>
      <div class="lib-filter"><div class="segmented small" role="radiogroup" aria-label="Style">${ICON_STYLES.map(([k, t]) => `<button type="button" data-style="${k}">${t}</button>`).join('')}</div></div>
      <div class="lib-status muted"></div><div class="lib-grid icons"></div>`;
    this.input = el.querySelector('input'); this.grid = el.querySelector('.lib-grid'); this.status = el.querySelector('.lib-status');
    let deb = 0;
    el.querySelector('form').onsubmit = (e) => { e.preventDefault(); this.search(); };
    this.input.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => this.search(), 400); });
    this.input.addEventListener('keydown', (e) => { if (!(e.altKey && /^(Digit|Numpad)[1-9]$/.test(e.code))) e.stopPropagation(); });
    el.querySelector('.lib-filter').onclick = (e) => { const b = e.target.closest('[data-style]'); if (b) { setSetting('libIconStyle', b.dataset.style); this.search(); } };
    bindGrid(hub, this.grid);
  }

  shown() { if (!this.done) this.search(); setTimeout(() => this.input.focus({ preventScroll: true }), 0); }

  async search() {
    const style = settings.libIconStyle || 'all';
    for (const b of this.el.querySelectorAll('[data-style]')) b.classList.toggle('active', b.dataset.style === style);
    const q = this.input.value.trim() || 'home', my = (this.req = (this.req || 0) + 1);
    this.status.textContent = 'Searching…';
    try {
      const { icons, sets } = await iconSearch(q, style);
      if (my !== this.req) return;
      this.done = true;
      this.status.innerHTML = icons.length ? `${this.input.value.trim() ? '' : 'Type to search 200,000+ icons · '}<a href="https://iconify.design" target="_blank" rel="noopener">Iconify</a> — each set has its own licence (on the card)` : `Nothing found for “${esc(q)}”.`;
      this.grid.innerHTML = gridHtml('icons', icons.map((id) => { const s = sets[id.split(':')[0]] || {}; const name = id.split(':')[1].replace(/-/g, ' '); return { id, name, thumb: iconThumb(id), light: true, meta: s.licence || '', tip: `${name} — ${s.name || id.split(':')[0]}${s.licence ? ` (${s.licence})` : ''}`, link: `https://icon-sets.iconify.design/${id.split(':')[0]}/?icon-filter=${encodeURIComponent(id.split(':')[1])}` }; }), 'Add to the scene');
    } catch (e) {
      if (my !== this.req) return;
      this.status.textContent = navigator.onLine === false ? 'Offline — the Library needs the internet.' : e.message;
    }
  }
}
