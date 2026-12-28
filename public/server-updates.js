import { t, bindText } from './i18n.js';

const STEPS = {
  queued: 'updates.queued',
  downloading: 'updates.server_downloading',
  waiting: 'updates.server_waiting',
  installing: 'updates.server_installing',
};

/** The updates of a Studio on a server, in the place of those of a PC: lib/server-updates.mjs. */
export function createServerUpdates({ $, api, getContext, primary, renderNotes, askConfirm, openPane }) {
  const badge = primary && document.getElementById('update-available');
  const message = (id, key, params) => bindText($(id), () => (key ? t(key, params) : ''));
  let timer,
    working = false;

  function render(meta, { force = false } = {}) {
    const { installed, published, newer, desktop, request, metaError } = meta;
    const step = STEPS[request?.status];
    const version = published?.version;
    if (badge) {
      badge.hidden = !newer || !!step || getContext().readOnly;
      badge.closest('.sidebar-settings-row')?.classList.toggle('has-update', !badge.hidden);
      if (newer) badge.title = t('updates.available_footer_title', { version });
    }
    $('remote-installed').textContent = installed;
    $('remote-published').textContent = version || t('updates.meta_unavailable');
    $('remote-notes').hidden = !published?.notes;
    if (published?.notes) renderNotes($('remote-notes-body'), published.notes);
    if (step) message('remote-status', step);
    else if (request?.status === 'failed' && newer && !force)
      message('remote-status', 'updates.server_failed', { detail: request.detail });
    else if (metaError) bindText($('remote-status'), () => metaError);
    else if (!newer) message('remote-status', 'updates.server_current');
    else message('remote-status', version === installed ? 'updates.server_image' : 'updates.available', { version });
    $('remote-request').hidden = !newer || !!step || !desktop.alive || getContext().readOnly;
    message('remote-hint', !desktop.alive && 'updates.server_no_updater');
    return !!step;
  }

  async function refresh({ force = false } = {}) {
    clearTimeout(timer);
    $('browser').hidden = $('native').hidden = true;
    $('remote').hidden = false;
    if (force) message('remote-status', 'updates.checking');
    $('remote-check').disabled = true;
    try {
      const meta = await api(`/api/updates/metadata${force ? '?refresh=1' : ''}`);
      const done = working && meta.request?.status === 'installed';
      working = render(meta, { force });
      // This page still comes from the previous version.
      if (done) return location.replace('/?settings=updates');
    } catch (error) {
      // Studio restarts, then asks for its access code again.
      if (working && error.status === 401) return location.replace('/?settings=updates');
      if (!working) bindText($('remote-status'), () => error.message);
    } finally {
      $('remote-check').disabled = false;
    }
    if (working) timer = setTimeout(refresh, 3000);
  }

  async function request() {
    message('confirm-title', 'updates.confirm_install_title');
    message('confirm-note', 'updates.server_confirm_note');
    message('proceed', 'updates.update_studio');
    if (!(await askConfirm($('confirm')))) return;
    try {
      await api('/api/updates/request', { method: 'POST', body: { confirmed: true } });
      await refresh();
    } catch (error) {
      bindText($('remote-status'), () => error.message);
    }
  }

  message('scope', 'updates.server_scope');
  message('remote-request', 'updates.update_studio');
  $('remote').querySelector('.update-remote-title').hidden = true;
  $('remote-check').onclick = () => void refresh({ force: true });
  $('remote-request').onclick = () => void request();
  if (badge) {
    const look = () => api('/api/updates/metadata').then(render, () => {});
    setTimeout(look, 10_000);
    setInterval(look, 30 * 60_000);
    badge.onclick = openPane;
  }
  return { refresh };
}
