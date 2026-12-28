// The document's name in the left panel's header, in place of "FreeDee": the file you opened, or the name you last
// saved under (Save as… / ⌘S). A new project (New file, opening other files) starts without one; an import into the
// open scene keeps it. Kept in the session state (localStorage 3dwalk.state.v1 → docName), so a reload and a project
// reopened from Recent show it again. The browser tab's title follows: "name — FreeDee".
import { settings } from './settings.js';
import { STATE_KEY_NAME } from './session.js';

const APP = 'FreeDee';

export class DocName {
  constructor(app) {
    this.app = app;
    this.name = null;
  }

  /** The name now (null: none — the header shows FreeDee). */
  get() { return this.name; }

  /** Set the name (a file's: "car.glb"; null clears it) and keep it with the session. */
  set(name) {
    this.name = name ? String(name) : null;
    this.render();
    this.store();
  }

  /** Back from the session's state (after a reload or a reopened project); without one, the first opened file's. */
  restore(state) {
    this.name = state?.docName || this.fromFiles();
    this.render();
    this.store();
  }

  /** The first file opened in the scene (not an added shape or the demo), or null. */
  fromFiles() {
    const e = this.app.models.entries.find((x) => x.source?.kind === 'files' || x.source?.kind === 'url');
    return e?.fileName || null;
  }

  /** The header and the tab title. */
  render() {
    const el = document.querySelector('.app-brand');
    if (el) {
      el.textContent = this.name || APP;
      el.title = this.name ? `${this.name} — ${APP}` : APP;
      el.classList.toggle('doc-name', !!this.name);
    }
    document.title = this.name ? `${this.name} — ${APP}` : APP;
  }

  /** Into the session's state (only with Autosave on, like the rest of it). */
  store() {
    if (!settings.restoreLast) return;
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY_NAME) || '{}');
      if (this.name) s.docName = this.name; else delete s.docName;
      localStorage.setItem(STATE_KEY_NAME, JSON.stringify(s));
    } catch { /* full / private */ }
  }
}
