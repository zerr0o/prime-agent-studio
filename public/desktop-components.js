import { t, onLanguageChange } from './i18n.js';

// What Studio runs its agents with comes with the application. This page tells what is there and
// what is missing; it installs nothing.

/** The Windows application on this PC. A browser and another device never have its commands. */
export const isDesktopApp = () =>
  window.__PRIME_STUDIO_DESKTOP__ === true && typeof window.__TAURI__?.core?.invoke === 'function';

let opener = null;
export function registerUpdatesOpener(open) {
  opener = open;
}
export const openUpdatesPane = () => opener?.();

let flight = null;
export function readComponentsStatus() {
  return (flight ||= window.__TAURI__.core
    .invoke('desktop_components', { action: 'status' })
    .finally(() => (flight = null)));
}

const NAMES = { engine: 'components.name_engine', python: 'components.name_python', bash: 'components.name_bash' };
const STATES = { ready: 'components.state_ready', pending: 'components.state_pending' };

export function createDesktopComponentsPanel({ onChange }) {
  const root = document.getElementById('studio-update-components');
  let components = {};
  function render() {
    if (!root) return;
    root.hidden = !isDesktopApp();
    document.getElementById('studio-update-components-detail-list').replaceChildren(
      ...Object.keys(NAMES)
        .filter((key) => components[key])
        .map((key) => {
          const { status, version, path } = components[key];
          const row = document.createElement('li');
          row.textContent = [t(NAMES[key]), version, t(STATES[status] || 'components.state_error')]
            .filter(Boolean)
            .join(' · ');
          if (path) {
            const place = document.createElement('small');
            place.textContent = path;
            row.append(place);
          }
          return row;
        }),
    );
  }
  onLanguageChange(render);
  return {
    async refresh() {
      const result = await readComponentsStatus();
      components = result?.components || {};
      render();
      onChange(result);
    },
  };
}
