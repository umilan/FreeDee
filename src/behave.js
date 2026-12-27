// Material behaviour: what a material does in walk mode — Bendable (the Gun dents it, a drop bends it where it
// lands), Breakable (the Gun shatters it into loose faces), Solid (fixed: Grab and the Gun can't move it),
// Detachable (Grab and the Gun take just that part, off its group and its place, not the whole layer — on its own
// or with Bendable or Breakable: stored as 'bendable+detachable'); none:
// an ordinary thing (Grab carries it, the Gun knocks it loose). Set in the Material section (the row under the
// material field) or by dragging rows of the Materials tab into its folders. Kept on the meshes that use the
// material (userData.behave, saved with the looks: looks.js), one ⌘Z (recordMaterial). A see-through material
// (opacity under 90 %: glass) is Breakable unless set otherwise; 'none' stored means cleared on purpose.

/** The behaviours: id, shown name, tip. */
export const BEHAVIOURS = [
  ['bendable', 'Bendable', 'Bendable — bends and dents (metal sheets, plastic, rubber)'],
  ['breakable', 'Breakable', 'Breakable — breaks into pieces (glass, ceramics, thin wood)'],
  ['solid', 'Solid', 'Solid — stays as it is (stone, concrete, thick steel)'],
  ['detachable', 'Detachable', 'Detachable — comes off: Grab and the Gun take just this part, off its group and its place (a handle, a wheel, a lamp shade); also with Bendable or Breakable'],
];
const KINDS = ['bendable', 'breakable', 'solid']; // (one of these; Detachable goes with Bendable or Breakable)
export const isBehaviour = (b) => BEHAVIOURS.some(([id]) => id === b);

/** A stored value ('bendable', 'bendable+detachable', 'detachable', 'none' …) is one we know. */
export function validBehave(s) {
  if (s === 'none') return true;
  const p = String(s || '').split('+');
  return p.length > 0 && p.length <= 2 && p.every((x) => isBehaviour(x)) && !(p.includes('solid') && p.includes('detachable')) && p.filter((x) => KINDS.includes(x)).length <= 1;
}

/** What a mesh is when nothing is set: Breakable when its material is see-through (opacity under 90 %), else none. */
export function defaultBehaviour(m) {
  const mats = [m.userData.origMaterial ?? m.material].flat();
  return mats.some((x) => x && (x.opacity ?? 1) < 0.9) ? 'breakable' : '';
}

/** A mesh's behaviour: { kind: 'bendable' | 'breakable' | 'solid' | '', detach }. Nothing stored: the default. */
function parse(m) {
  const s = m?.userData?.behave;
  if (s === 'none') return { kind: '', detach: false };
  if (!s || !validBehave(s)) return { kind: m ? defaultBehaviour(m) : '', detach: false };
  const p = s.split('+');
  return { kind: p.find((x) => KINDS.includes(x)) || '', detach: p.includes('detachable') };
}

/** A mesh's kind ('' : none) — Bendable, Breakable or Solid; whether it is also Detachable: isDetachable. */
export function behaviourOfMesh(m) { return parse(m).kind; }

/** Does this part come off (Detachable, alone or with Bendable / Breakable)? */
export function isDetachable(m) { return !!m?.isMesh && parse(m).detach; }

/** The kind shared by the meshes ('' : none; 'mixed': they differ). */
export function behaviourOf(meshes) {
  let out;
  for (const m of meshes) { const b = behaviourOfMesh(m); if (out === undefined) out = b; else if (out !== b) return 'mixed'; }
  return out || '';
}

/** Are all the meshes Detachable (true), none (false), or some ('mixed')? */
export function detachOf(meshes) {
  let on = 0, n = 0;
  for (const m of meshes) { n++; if (parse(m).detach) on++; } // (an array or a Set)
  return on === 0 ? false : on === n ? true : 'mixed';
}

/** Store kind + detach on m (nothing stored when that is what it would be anyway). */
function store(m, kind, detach) {
  if (kind === 'solid') detach = false; // (a Solid thing doesn't come off)
  const v = [kind, detach ? 'detachable' : ''].filter(Boolean).join('+');
  if (v) m.userData.behave = v; else if (defaultBehaviour(m)) m.userData.behave = 'none'; else delete m.userData.behave; // (cleared on glass: none on purpose)
}

/** Does o (or anything in it) have a Solid material? */
export function hasSolid(o) {
  let s = false;
  o?.traverse((x) => { if (!s && x.isMesh && !x.userData.lookPart && behaviourOfMesh(x) === 'solid') s = true; });
  return s;
}

/**
 * Change the meshes' behaviour, one ⌘Z, saved. b: a kind ('bendable' / 'breakable' / 'solid': Detachable stays, but
 * not with Solid), 'detachable' (added; Solid goes), '-detachable' (taken off), '-kind' (the kind cleared, Detachable
 * stays) or '' (everything cleared).
 */
export function setBehaviour(app, meshes, b) {
  meshes = meshes.filter((m) => app.models.entryOf(m));
  if (!meshes.length) return;
  const before = app.matState(meshes);
  for (const m of meshes) {
    const { kind, detach } = parse(m);
    if (!b) store(m, '', false);
    else if (b === 'detachable') store(m, kind === 'solid' ? '' : kind, true);
    else if (b === '-detachable') store(m, kind, false);
    else if (b === '-kind') store(m, '', detach);
    else store(m, b, b === 'solid' ? false : detach);
  }
  const all = meshes.map(parse)[0], name = [BEHAVIOURS.find(([id]) => id === all.kind)?.[1], all.detach ? 'Detachable' : ''].filter(Boolean).join(' + ');
  app.recordMaterial(meshes, before, 'Material behaviour');
  if (app.walkPhys) app.walkPhys.detList = app.walkPhys.bendList = app.walkPhys.breakList = null; // (walk mode's list of Detachable parts)
  app.session.saveState();
  app.renderSelection();
  app.toast(name ? `Behaviour: ${name}` : 'Behaviour cleared', '', 1200);
}

/** The Interactivity section's Behaviour row: one of Bendable / Breakable / Solid, and Detachable on top of Bendable or Breakable (a click on a lit one clears it). */
export function behaviourRowHtml(meshes) {
  const cur = behaviourOf(meshes), det = detachOf(meshes);
  const lit = (id) => (id === 'detachable' ? det === true : id === cur);
  const mixed = cur === 'mixed' || det === 'mixed';
  return `<div class="behave-row"><div class="behave-label muted" title="What the material does when things happen to it — Detachable goes with Bendable or Breakable · click a lit one again to clear it">Behaviour${mixed ? ' · mixed' : ''}</div>
    <div class="segmented behave-seg" role="group" aria-label="Material behaviour">${BEHAVIOURS.map(([id, t, tip]) => `<button type="button" role="${id === 'detachable' ? 'checkbox' : 'radio'}" data-behave="${id}" aria-checked="${lit(id)}" class="${lit(id) ? 'active' : ''}${id === 'detachable' ? ' behave-extra' : ''}" title="${tip}${id === 'detachable' ? ' — also with Bendable or Breakable' : ''}${lit(id) ? ' (click again: off)' : ''}">${t}</button>`).join('')}</div></div>`;
}

/** Bind the row: meshesFn gives the meshes it sets. */
export function bindBehaviourRow(app, el, meshesFn) {
  el.querySelector('.behave-seg')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-behave]');
    if (!b) return;
    const meshes = meshesFn(), id = b.dataset.behave;
    if (id === 'detachable') setBehaviour(app, meshes, detachOf(meshes) === true ? '-detachable' : 'detachable');
    else setBehaviour(app, meshes, behaviourOf(meshes) === id ? '-kind' : id);
  });
}
