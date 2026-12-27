// Closing guard (Settings → App → Loading → Guard against closing the tab): the keys that close the tab or the browser
// are kept from it, as far as a web page can.
// - ⌘W / Ctrl+W, ⌘⇧W / Ctrl+Shift+W, ⌘Q / Ctrl+Q, Ctrl+F4, Alt+F4 are caught first and do nothing here (a toast
//   says so). Browsers keep some of these for themselves (Chrome's Ctrl/⌘+W, ⌘Q on macOS) and close anyway, so also:
// - closing or leaving the page asks first ("Leave site?"), while a model is open — the browser's own question;
// - in full screen (the Fullscreen API), Chrome and Edge's keyboard lock takes W, Q and F4 from the browser.
// Reload app (reload.js) leaves without asking.
import { settings } from './settings.js';

let leaving = false;
/** The next unload is ours (Reload app): no question. */
export function allowLeave() { leaving = true; }

/** Catch the closing keys and ask before the page goes. */
export function installKeyGuard(app) {
  const on = () => settings.blockClose !== false;
  const closing = (e) => {
    const k = (e.key || '').toLowerCase(), mod = e.metaKey || e.ctrlKey;
    return (mod && (k === 'w' || k === 'q')) || ((e.ctrlKey || e.altKey) && e.key === 'F4');
  };
  let told = 0;
  window.addEventListener('keydown', (e) => {
    if (!on() || !closing(e)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (performance.now() - told > 2000) { told = performance.now(); app.toast('Closing shortcut blocked — close the tab with the mouse (Settings → App)', '', 2200); }
  }, true);
  window.addEventListener('beforeunload', (e) => {
    if (!on() || leaving || !app.models?.entries?.length) return;
    e.preventDefault();
    e.returnValue = ''; // (older browsers: the question needs a value)
  });
  const lockKeys = () => {
    if (document.fullscreenElement && on()) navigator.keyboard?.lock?.(['KeyW', 'KeyQ', 'F4']).catch(() => {});
    else navigator.keyboard?.unlock?.();
  };
  document.addEventListener('fullscreenchange', lockKeys);
}
