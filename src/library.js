// Library (left panel tab): search Sketchfab for downloadable models and add them to the scene. Searching needs no
// account (Sketchfab's public search); downloading needs the user's own Sketchfab API token, pasted here once and
// kept in this browser only (localStorage, sent to api.sketchfab.com and nowhere else). A result is added by
// dragging its card onto the view (it lands on the ground under the pointer) or with its + button (where the view
// looks). The model comes as one .glb (else the glTF zip) and opens like an imported file — kept with the session.
// The layer is named with its author and licence (most models are CC Attribution: their author must be credited).
import * as THREE from 'three';
import { icon } from './icons.js';
import { settings, setSetting } from './settings.js';

const DETAIL = [[0, 'Any'], [10000, '10k'], [50000, '50k'], [200000, '200k']]; // triangles: Sketchfab's max_face_count

const API = 'https://api.sketchfab.com/v3';
const TOKEN_KEY = '3dwalk.sketchfabToken'; // (storage keys keep the old name)
const TOKEN_HELP = 'https://sketchfab.com/settings/password';
const MIME = 'application/x-freedee-library';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mb = (n) => (n > 0 ? (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`) : '');
const kTri = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : `${n || 0}`);
/** A licence's short name (CC Attribution-NonCommercial → CC BY-NC). */
function shortLicence(label) {
  if (!label) return '';
  const l = label.toLowerCase();
  if (!l.startsWith('cc')) return label;
  if (l.includes('cc0') || l.includes('public domain')) return 'CC0';
  let s = 'CC BY';
  if (l.includes('noncommercial')) s += '-NC';
  if (l.includes('noderivs')) s += '-ND';
  if (l.includes('sharealike')) s += '-SA';
  return s;
}

export class Library {
  constructor(app, el) {
    this.app = app; this.el = el;
    this.items = []; this.next = null; this.query = ''; this.busy = false; this.loading = new Set();
    el.innerHTML = `
      <form class="lib-search" role="search">
        <input type="search" placeholder="Search Sketchfab…" aria-label="Search downloadable models on Sketchfab" enterkeyhint="search">
      </form>
      <div class="lib-filter">
        <div class="segmented small" role="radiogroup" aria-label="Triangles at most" title="Only models with at most this many triangles (low poly: 10k)">${DETAIL.map(([v, t]) => `<button type="button" data-max="${v}" title="${v ? `At most ${t} triangles` : 'Any number of triangles'}">${v ? `≤${t}` : t}</button>`).join('')}</div>
        <button type="button" class="icon-btn sm lib-sort" data-sort aria-label="Fewest triangles first" title="Fewest triangles first (sorts the results loaded so far — Sketchfab can't sort by it)">${icon('sortFew')}</button>
      </div>
      <div class="lib-token"></div>
      <div class="lib-status muted"></div>
      <div class="lib-grid"></div>
      <div class="lib-more" hidden><button type="button" class="btn small">More results</button></div>`;
    this.input = el.querySelector('input');
    this.grid = el.querySelector('.lib-grid');
    this.status = el.querySelector('.lib-status');
    this.moreRow = el.querySelector('.lib-more');
    el.querySelector('form').onsubmit = (e) => { e.preventDefault(); this.search(this.input.value); };
    let deb = 0;
    this.input.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => this.search(this.input.value), 450); });
    this.input.addEventListener('keydown', (e) => { if (!(e.altKey && /^(Digit|Numpad)[1-9]$/.test(e.code))) e.stopPropagation(); }); // (typing is not the app's shortcuts)
    this.moreRow.querySelector('button').onclick = () => this.more();
    const filter = el.querySelector('.lib-filter');
    const mark = () => {
      for (const b of filter.querySelectorAll('[data-max]')) { const on = +b.dataset.max === (settings.libMaxTris || 0); b.classList.toggle('active', on); b.setAttribute('aria-checked', on); }
      const s = filter.querySelector('[data-sort]'); s.classList.toggle('active', !!settings.libFewest); s.setAttribute('aria-pressed', !!settings.libFewest);
    };
    mark();
    filter.onclick = (e) => {
      const m = e.target.closest('[data-max]'), s = e.target.closest('[data-sort]');
      if (m) { setSetting('libMaxTris', +m.dataset.max); mark(); this.search(this.input.value); }
      if (s) { setSetting('libFewest', !settings.libFewest); mark(); this.renderGrid(); }
    };
    this.grid.addEventListener('click', (e) => {
      const add = e.target.closest('[data-add]');
      if (add) { e.preventDefault(); this.add(add.dataset.add); }
    });
    this.grid.addEventListener('dragstart', (e) => {
      const card = e.target.closest?.('[data-uid]');
      if (!card) return;
      e.dataTransfer.setData(MIME, card.dataset.uid);
      e.dataTransfer.effectAllowed = 'copy';
    });
    this.bindDrop();
    this.renderToken();
  }

  get token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
  set token(v) { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } }

  /** The token row: how to get one (none yet), or that it is set (with Remove). */
  renderToken() {
    const box = this.el.querySelector('.lib-token');
    if (this.token) {
      box.innerHTML = `<div class="lib-token-ok muted">${icon('check')}<span>Sketchfab token set — drag a model onto the view, or tap +</span><button type="button" class="btn small" data-tk="remove" title="Forget the token in this browser">Remove</button></div>`;
    } else {
      box.innerHTML = `<div class="lib-token-help">
        <b>To add models, connect your Sketchfab account</b>
        <ol>
          <li>Sign in (or sign up, free) at <a href="https://sketchfab.com/login" target="_blank" rel="noopener">sketchfab.com</a>.</li>
          <li>Open <a href="${TOKEN_HELP}" target="_blank" rel="noopener">Settings → Password &amp; API</a>.</li>
          <li>Copy <i>Your API token</i> and paste it here.</li>
        </ol>
        <form class="lib-token-form"><input type="password" autocomplete="off" placeholder="API token" aria-label="Sketchfab API token"><button type="submit" class="btn small primary">Save</button></form>
        <p class="muted">Kept in this browser only and sent only to Sketchfab. Searching works without it.</p>
      </div>`;
      const f = box.querySelector('form'), inp = f.querySelector('input');
      inp.addEventListener('keydown', (e) => { if (!(e.altKey && /^(Digit|Numpad)[1-9]$/.test(e.code))) e.stopPropagation(); });
      f.onsubmit = (e) => { e.preventDefault(); const v = inp.value.trim(); if (!v) return; this.token = v; this.renderToken(); this.renderGrid(); this.app.toast('Sketchfab token saved', '', 1400); };
    }
    const rm = box.querySelector('[data-tk="remove"]');
    if (rm) rm.onclick = () => { this.token = ''; this.renderToken(); this.renderGrid(); };
  }

  /** The tab was opened: start with something to look at. */
  shown() {
    if (!this.items.length && !this.busy) this.search(this.input.value || '');
    setTimeout(() => this.input.focus({ preventScroll: true }), 0);
  }

  async search(q) {
    this.query = q.trim();
    const p = new URLSearchParams({ type: 'models', downloadable: 'true', count: '24', archives_flavours: 'false' });
    if (this.query) p.set('q', this.query); else p.set('sort_by', '-likeCount');
    if (settings.libMaxTris > 0) p.set('max_face_count', String(settings.libMaxTris)); // (low poly: the filter row)
    this.items = []; this.next = null;
    await this.fetchPage(`${API}/search?${p}`);
  }

  async more() { if (this.next) await this.fetchPage(this.next); }

  async fetchPage(url) {
    const my = (this.req = (this.req || 0) + 1);
    this.busy = true;
    this.status.textContent = 'Searching…';
    this.moreRow.hidden = true;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Sketchfab search failed (${r.status})`);
      const j = await r.json();
      if (my !== this.req) return; // a newer search
      this.items.push(...(j.results || []).filter((m) => m.isDownloadable !== false));
      this.next = j.next || null;
      this.status.textContent = this.items.length ? (this.query ? '' : 'Popular downloadable models') : `Nothing found${this.query ? ` for “${this.query}”` : ''}.`;
      this.renderGrid();
    } catch (err) {
      if (my !== this.req) return;
      this.status.textContent = navigator.onLine === false ? 'Offline — the Library needs the internet.' : (err.message || 'Search failed');
    } finally {
      if (my === this.req) this.busy = false;
    }
  }

  renderGrid() {
    const can = !!this.token, drag = can && !document.body.classList.contains('tablet');
    const list = settings.libFewest ? [...this.items].sort((a, b) => (a.faceCount || 0) - (b.faceCount || 0)) : this.items; // (fewest triangles first)
    this.grid.innerHTML = list.map((m) => {
      const imgs = (m.thumbnails?.images || []).filter((i) => i.width >= 200).sort((a, b) => a.width - b.width);
      const img = imgs[0]?.url || m.thumbnails?.images?.[0]?.url || '';
      const a = m.archives || {}, size = a.glb?.size || a.gltf?.size, lic = shortLicence(m.license?.label), who = m.user?.displayName || m.user?.username || '';
      const busy = this.loading.has(m.uid);
      return `<div class="lib-card${busy ? ' busy' : ''}" data-uid="${esc(m.uid)}" draggable="${drag}" title="${esc(m.name)} — by ${esc(who)}${m.license?.label ? ` · ${esc(m.license.label)}` : ''}${drag ? '\nDrag onto the view to add it' : ''}">
        <div class="lib-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" draggable="false">` : ''}
          <button type="button" class="lib-add icon-btn sm" data-add="${esc(m.uid)}" ${can && !busy ? '' : 'disabled'} title="${can ? 'Add to the scene (where the view looks)' : 'Set your Sketchfab token first (above)'}" aria-label="Add ${esc(m.name)}">${busy ? '<span class="lib-spin"></span>' : icon('plus')}</button>
          <a class="lib-open icon-btn sm" href="${esc(m.viewerUrl)}" target="_blank" rel="noopener" title="Open on Sketchfab" aria-label="Open on Sketchfab" draggable="false">${icon('external')}</a>
        </div>
        <div class="lib-name">${esc(m.name)}</div>
        <div class="lib-meta muted">${esc(who)}</div>
        <div class="lib-meta muted">${[lic, `${kTri(m.faceCount)} tris`, mb(size)].filter(Boolean).map(esc).join(' · ')}</div>
      </div>`;
    }).join('');
    this.moreRow.hidden = !this.next;
  }

  /** Download model uid and add it to the scene (at: where on the ground, else where the view looks). */
  async add(uid, at = null) {
    const m = this.items.find((x) => x.uid === uid);
    if (!m || this.loading.has(uid)) return;
    if (!this.token) { this.app.toast('Set your Sketchfab token in the Library first', 'warn', 2400); return; }
    const app = this.app;
    this.loading.add(uid); this.renderGrid();
    try {
      app.toast(`Downloading ${m.name}…`, '', 2000);
      const r = await fetch(`${API}/models/${uid}/download`, { headers: { Authorization: `Token ${this.token}` } });
      if (r.status === 401) throw new Error('Sketchfab did not accept the token — check it (Library → Remove, then paste it again)');
      if (r.status === 403) throw new Error('Sketchfab does not allow downloading this model with your account');
      if (r.status === 429) throw new Error('Too many downloads for now — Sketchfab asks to wait a little');
      if (!r.ok) throw new Error(`Sketchfab download failed (${r.status})`);
      const j = await r.json(), pick = j.glb ? ['glb', j.glb] : j.gltf ? ['zip', j.gltf] : null;
      if (!pick) throw new Error('This model has no glTF download');
      const f = await fetch(pick[1].url);
      if (!f.ok) throw new Error(`Download failed (${f.status})`);
      const blob = await f.blob();
      const who = m.user?.displayName || m.user?.username || 'unknown', lic = shortLicence(m.license?.label);
      const name = `${m.name} (${who}${lic ? `, ${lic}` : ''})`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
      const files = [{ path: `${name}.${pick[0]}`, file: blob }];
      const had = new Set(app.models.entries);
      if (app.models.entries.length) await app.loadFiles(files, { keep: true, place: at });
      else await app.openFiles(files);
      const e = app.models.entries.find((x) => !had.has(x));
      if (!e) return;
      e.name = e.wrapper.name = name; // (no .glb on the layer)
      app.session?.saveState?.(); app.tree.render(); app.renderFileBar?.();
      app.toast(`${m.name} by ${who} added${m.license?.label ? ` — ${m.license.label}: credit the author` : ''}`, '', 3200);
    } catch (err) {
      console.error(err);
      app.toast(err.message || String(err), 'error', 5000);
    } finally {
      this.loading.delete(uid); this.renderGrid();
    }
  }

  /** A card dropped on the view: added on the ground under the pointer. */
  bindDrop() {
    const app = this.app, cv = app.viewer.renderer.domElement;
    const ours = (e) => [...(e.dataTransfer?.types || [])].includes(MIME);
    const overView = (e) => { const r = cv.getBoundingClientRect(), el = document.elementFromPoint(e.clientX, e.clientY); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && (el === cv || cv.contains(el)); };
    // (before the app's own file drop, which would take the card for a link)
    for (const t of ['dragenter', 'dragover']) window.addEventListener(t, (e) => {
      if (!ours(e)) return;
      e.stopImmediatePropagation(); e.preventDefault();
      e.dataTransfer.dropEffect = overView(e) ? 'copy' : 'none';
    }, true);
    window.addEventListener('drop', (e) => {
      if (!ours(e)) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (!overView(e)) return;
      this.add(e.dataTransfer.getData(MIME), this.groundAt(e.clientX, e.clientY));
    }, true);
  }

  /** The ground point under screen x, y (null: looking at the sky). */
  groundAt(x, y) {
    const app = this.app, cam = app.viewer.camera, r = app.viewer.renderer.domElement.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), cam);
    const gy = app.groundY ?? app.viewer.gridY ?? 0, d = rc.ray.direction;
    if (Math.abs(d.y) < 1e-6) return null;
    const t = (gy - rc.ray.origin.y) / d.y;
    return t > 0 ? rc.ray.origin.clone().addScaledVector(d, t).setY(gy) : null;
  }
}
