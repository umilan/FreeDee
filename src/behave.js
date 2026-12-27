// Material behaviour: what a material does in walk mode — Bendable (the Gun dents it, a drop bends it where it
// lands), Breakable (the Gun shatters it into loose faces), Solid (fixed: Grab and the Gun can't move it),
// Detachable (Grab and the Gun take just that part, off its group and its place, not the whole layer); none:
// an ordinary thing (Grab carries it, the Gun knocks it loose). Set in the Material section (the row under the
// material field) or by dragging rows of the Materials tab into its folders. Kept on the meshes that use the
// material (userData.behave, saved with the looks: looks.js), one ⌘Z (recordMaterial). A see-through material
// (opacity under 90 %: glass) is Breakable unless set otherwise; 'none' stored means cleared on purpose.

/** The behaviours: id, shown name, tip. */
export const BEHAVIOURS = [
  ['bendable', 'Bendable', 'Bendable — bends and dents (metal sheets, plastic, rubber)'],
  ['breakable', 'Breakable', 'Breakable — breaks into pieces (glass, ceramics, thin wood)'],
  ['solid', 'Solid', 'Solid — stays as it is (stone, concrete, thick steel)'],
  ['detachable', 'Detachable', 'Detachable — comes off: Grab and the Gun take just this part, off its group and its place (a handle, a wheel, a lamp shade)'],
];
export const isBehaviour = (b) => BEHAVIOURS.some(([id]) => id === b);

/** What a mesh is when nothing is set: Breakable when its material is see-through (opacity under 90 %), else none. */
export function defaultBehaviour(m) {
  const mats = [m.userData.origMaterial ?? m.material].flat();
  return mats.some((x) => x && (x.opacity ?? 1) < 0.9) ? 'breakable' : '';
}

/** A mesh's behaviour: its own, else the default ('' : none). */
export function behaviourOfMesh(m) {
  const b = m?.userData?.behave;
  return b === 'none' ? '' : isBehaviour(b) ? b : m ? defaultBehaviour(m) : '';
}

/** The behaviour shared by the meshes ('' : none; 'mixed': they differ). */
export function behaviourOf(meshes) {
  let out;
  for (const m of meshes) { const b = behaviourOfMesh(m); if (out === undefined) out = b; else if (out !== b) return 'mixed'; }
  return out || '';
}

/** Does o (or anything in it) have a Solid material? */
export function hasSolid(o) {
  let s = false;
  o?.traverse((x) => { if (!s && x.isMesh && !x.userData.lookPart && behaviourOfMesh(x) === 'solid') s = true; });
  return s;
}

/** Give the meshes behaviour b ('' clears it): one ⌘Z, saved. */
export function setBehaviour(app, meshes, b) {
  meshes = meshes.filter((m) => app.models.entryOf(m));
  if (!meshes.length) return;
  const before = app.matState(meshes);
  for (const m of meshes) { if (b) m.userData.behave = b; else if (defaultBehaviour(m)) m.userData.behave = 'none'; else delete m.userData.behave; } // (cleared on glass: none on purpose)
  const name = BEHAVIOURS.find(([id]) => id === b)?.[1];
  app.recordMaterial(meshes, before, 'Material behaviour');
  app.session.saveState();
  app.renderSelection();
  app.toast(name ? `Behaviour: ${name}` : 'Behaviour cleared', '', 1200);
}

/** The Material section's Behaviour row for the meshes of the selection's materials (a click on the lit one clears it). */
export function behaviourRowHtml(meshes) {
  const cur = behaviourOf(meshes);
  return `<div class="behave-row"><div class="behave-label muted" title="What the material does when things happen to it — click the lit one again to clear">Behaviour${cur === 'mixed' ? ' · mixed' : ''}</div>
    <div class="segmented behave-seg" role="radiogroup" aria-label="Material behaviour">${BEHAVIOURS.map(([id, t, tip]) => `<button type="button" role="radio" data-behave="${id}" aria-checked="${id === cur}" class="${id === cur ? 'active' : ''}" title="${tip}${id === cur ? ' (click again: none)' : ''}">${t}</button>`).join('')}</div></div>`;
}

/** Bind the row: meshesFn gives the meshes it sets. */
export function bindBehaviourRow(app, el, meshesFn) {
  el.querySelector('.behave-seg')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-behave]');
    if (!b) return;
    const meshes = meshesFn();
    setBehaviour(app, meshes, behaviourOf(meshes) === b.dataset.behave ? '' : b.dataset.behave);
  });
}
