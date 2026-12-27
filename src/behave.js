// Material behaviour: what a material does when things happen to it — Bendable, Breakable or Solid (none: not
// set). Set in the Material section (the row under the material field) or by dragging rows of the Materials tab
// into its folders. Kept on the meshes that use the material (userData.behave, saved with the looks: looks.js),
// one ⌘Z (recordMaterial). What each behaviour does comes later; for now it is only recorded.

/** The behaviours: id, shown name, tip. */
export const BEHAVIOURS = [
  ['bendable', 'Bendable', 'Bendable — bends and dents (metal sheets, plastic, rubber)'],
  ['breakable', 'Breakable', 'Breakable — breaks into pieces (glass, ceramics, thin wood)'],
  ['solid', 'Solid', 'Solid — stays as it is (stone, concrete, thick steel)'],
];
export const isBehaviour = (b) => BEHAVIOURS.some(([id]) => id === b);

/** The behaviour shared by the meshes ('' : none set; 'mixed': they differ). */
export function behaviourOf(meshes) {
  let out;
  for (const m of meshes) { const b = m.userData.behave || ''; if (out === undefined) out = b; else if (out !== b) return 'mixed'; }
  return out || '';
}

/** Give the meshes behaviour b ('' clears it): one ⌘Z, saved. */
export function setBehaviour(app, meshes, b) {
  meshes = meshes.filter((m) => app.models.entryOf(m));
  if (!meshes.length) return;
  const before = app.matState(meshes);
  for (const m of meshes) { if (b) m.userData.behave = b; else delete m.userData.behave; }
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
