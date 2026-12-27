// Iconify (iconify.design): one search over 200,000+ free icons from 150+ open sets (Lucide, Material, Tabler,
// Phosphor, emoji …) — no account, no key. Used by the Library's Icons (libhub.js): an icon comes in as an .svg file,
// so it opens like any SVG (Shapes or Decal: svgimport.js). Each set has its own licence (most MIT / Apache / CC BY):
// shown on the card.
const API = 'https://api.iconify.design';

/** Styles: the sets searched (null: all). */
export const ICON_STYLES = [
  ['all', 'All', null],
  ['line', 'Line', 'lucide,tabler,ph,iconoir,carbon'],
  ['filled', 'Filled', 'material-symbols,mdi,ic,fa6-solid,bi'],
  ['emoji', 'Emoji', 'noto,twemoji,fluent-emoji-flat,openmoji'],
];

/** Search: { icons: ['prefix:name' …], sets: { prefix: { name, licence, url } } }. */
export async function iconSearch(q, style = 'all', limit = 96) {
  const p = new URLSearchParams({ query: q, limit: String(limit) });
  const pre = ICON_STYLES.find((s) => s[0] === style)?.[2];
  if (pre) p.set('prefixes', pre);
  const r = await fetch(`${API}/search?${p}`);
  if (!r.ok) throw new Error(`Icon search failed (${r.status})`);
  const j = await r.json(), sets = {};
  for (const [k, c] of Object.entries(j.collections || {})) sets[k] = { name: c.name || k, licence: c.license?.title || c.license?.spdx || '', url: c.license?.url || '' };
  return { icons: j.icons || [], sets };
}

/** A small preview image of icon 'prefix:name'. */
export function iconThumb(full) { const [p, n] = full.split(':'); return `${API}/${encodeURIComponent(p)}/${encodeURIComponent(n)}.svg?height=48`; }

/** Icon 'prefix:name' as an .svg File (one colour icons in dark grey; emoji keep theirs). */
export async function iconFile(full) {
  const [p, n] = full.split(':');
  const r = await fetch(`${API}/${encodeURIComponent(p)}/${encodeURIComponent(n)}.svg?height=512&color=%23222222`);
  if (!r.ok) throw new Error(`Icon download failed (${r.status})`);
  return new File([await r.text()], `${n} (${p}).svg`, { type: 'image/svg+xml' });
}
