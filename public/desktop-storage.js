// Storage preferences: measure the local Python uv cache on demand and delete
// what the user explicitly checks. Desktop-only Tauri bridge. Package names and
// byte counts only: no path, no project and no personal data crosses this panel.
import { t, getLanguage, onLanguageChange } from './i18n.js';

const core = () => window.__TAURI__?.core;
export const isStorageAvailable = () =>
  window.__PRIME_STUDIO_DESKTOP__ === true && typeof core()?.invoke === 'function';

export function formatBytes(value, language = getLanguage()) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = t('storage.units').split(' ');
  let size = bytes,
    rank = 0;
  while (size >= 1024 && rank < units.length - 1) {
    size /= 1024;
    rank += 1;
  }
  const digits = rank === 0 ? 0 : rank >= 3 ? 2 : 1;
  const amount = new Intl.NumberFormat(language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(size);
  return `${amount} ${units[rank]}`;
}

export function normalizeScan(raw) {
  const size = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
  const packages = Array.isArray(raw?.packages) ? raw.packages : [];
  return {
    revision: typeof raw?.revision === 'string' ? raw.revision : '',
    logical: size(raw?.logical),
    allocated: size(raw?.allocated),
    reclaimable: size(raw?.reclaimable),
    canCleanAll: raw?.canCleanAll === true,
    // Conservative per-package gains, biggest first: the order is the ranking
    // the panel promises, never the backend enumeration order.
    packages: packages
      .filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim())
      .map((entry) => ({
        name: entry.name.trim(),
        logical: size(entry.logical),
        reclaimable: size(entry.reclaimable),
      }))
      .sort((a, b) => b.reclaimable - a.reclaimable || a.name.localeCompare(b.name)),
  };
}

export function storageErrorKey(reason) {
  const code = String(reason?.message || reason || '');
  return (
    {
      storage_busy: 'storage.busy',
      storage_changed: 'storage.error_changed',
      storage_unsafe: 'storage.error_unsafe',
      storage_failed: 'storage.error_failed',
      storage_unavailable: 'storage.error_unavailable',
      agents_running: 'storage.error_agents',
      setup_busy: 'components.error_setup_busy',
      update_busy: 'components.error_setup_busy',
    }[code] || 'storage.error_failed'
  );
}

function createPanel() {
  const dialog = document.getElementById('storage-dialog');
  const confirmDialog = document.getElementById('storage-confirm');
  if (!dialog || !confirmDialog) return null;
  const $ = (id) => document.getElementById('storage-' + id);
  let scan = null,
    selection = new Set(),
    busy = '',
    statusKey = '',
    errorKey = '',
    flight = null,
    cleanAll = false;

  const matching = () => {
    const needle = $('search').value.trim().toLowerCase();
    return (scan?.packages || []).filter((entry) => !needle || entry.name.toLowerCase().includes(needle));
  };
  const selectedGain = () =>
    (scan?.packages || [])
      .filter((entry) => selection.has(entry.name))
      .reduce((total, entry) => total + entry.reclaimable, 0);

  function renderSummary() {
    const working = busy !== '';
    $('selection').textContent = selection.size
      ? t('storage.selection', { count: selection.size, size: formatBytes(selectedGain()) })
      : t('storage.selection_empty');
    $('clean').disabled = working || !selection.size;
    $('clean-all').hidden = !scan?.canCleanAll;
    $('clean-all').disabled = working;
    $('measure').disabled = working;
    $('search').disabled = working || !scan;
    $('list').inert = working;
    $('feedback').hidden = !working && !statusKey && !errorKey;
    $('elapsed').hidden = $('spinner').hidden = !working;
    $('status').textContent = working ? t(busy) : statusKey ? t(statusKey) : '';
    $('error').textContent = errorKey ? t(errorKey) : '';
    $('error').hidden = !errorKey;
  }

  function row(entry) {
    const item = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selection.has(entry.name);
    box.onchange = () => {
      statusKey = errorKey = '';
      if (box.checked) selection.add(entry.name);
      else selection.delete(entry.name);
      // Keyboard focus stays on the checkbox: only the amounts are recomputed.
      renderSummary();
    };
    const name = document.createElement('span');
    name.className = 'storage-name';
    name.textContent = entry.name;
    const gain = document.createElement('span');
    gain.className = 'storage-gain';
    gain.textContent = formatBytes(entry.reclaimable);
    const detail = document.createElement('small');
    detail.className = 'storage-detail';
    detail.textContent = formatBytes(entry.logical);
    box.setAttribute('aria-label', `${entry.name} · ${t('storage.logical')} ${detail.textContent} · ${t('storage.reclaimable')} ${gain.textContent}`);
    label.append(box, name, detail, gain);
    item.append(label);
    return item;
  }

  function render() {
    $('logical').textContent = scan ? formatBytes(scan.logical) : '—';
    $('allocated').textContent = scan ? formatBytes(scan.allocated) : '—';
    $('reclaimable').textContent = scan ? formatBytes(scan.reclaimable) : '—';
    $('results').hidden = !scan;
    const rows = matching();
    $('list').replaceChildren(...rows.map(row));
    $('count').textContent = scan ? t('storage.packages_count', { count: rows.length }) : '';
    $('empty').textContent = t(scan?.packages.length ? 'storage.no_match' : scan?.logical ? 'storage.no_packages' : 'storage.empty');
    $('empty').hidden = !scan || rows.length > 0;
    renderSummary();
  }

  // One operation at a time; the panel never fires a second native call while
  // a scan or a cleanup is still running.
  function run(kind, task) {
    if (flight) return flight;
    busy = kind;
    errorKey = '';
    statusKey = '';
    const started = performance.now();
    const elapsed = () => {
      $('elapsed').textContent = `${Math.floor((performance.now() - started) / 1000)} s`;
    };
    elapsed();
    const timer = setInterval(elapsed, 1000);
    renderSummary();
    flight = task().finally(() => {
      clearInterval(timer);
      flight = null;
      busy = '';
      render();
    });
    return flight;
  }

  async function scanNow() {
    busy = statusKey === 'storage.cleaned' ? 'storage.refreshing' : 'storage.measuring';
    renderSummary();
    try {
      scan = normalizeScan(await core().invoke('desktop_storage_scan'));
      // Names and gains come from this measurement only.
      selection.clear();
    } catch (reason) {
      scan = null;
      selection.clear();
      const failure = storageErrorKey(reason);
      errorKey = statusKey === 'storage.cleaned' ? 'storage.refresh_failed'
        : failure === 'storage.error_failed' ? 'storage.error_measure' : failure;
      statusKey = '';
    }
  }

  // A stale revision or a failed deletion can leave the cache changed: those
  // cases re-measure (keeping the reason), a refusal leaves the figures alone.
  const RESCAN = ['storage.error_changed', 'storage.error_failed'];
  async function clean(all) {
    const revision = scan?.revision || '';
    const packages = all ? [] : [...selection];
    if (!revision || (!all && !packages.length)) return;
    try {
      await core().invoke('desktop_storage_clean', { revision, packages, all });
      statusKey = 'storage.cleaned';
      await scanNow();
    } catch (reason) {
      const failure = storageErrorKey(reason);
      if (RESCAN.includes(failure)) await scanNow();
      if (!errorKey || failure === 'storage.error_failed') errorKey = failure;
    }
  }

  function ask(all) {
    cleanAll = all;
    const gain = formatBytes(all ? scan.reclaimable : selectedGain());
    $('confirm-title').textContent = all
      ? t('storage.confirm_all_title')
      : t('storage.confirm_selection_title', { count: selection.size });
    $('confirm-note').textContent = t(all ? 'storage.confirm_all_note' : 'storage.confirm_selection_note', {
      size: gain,
    });
    $('confirm-names').textContent = all ? '' : [...selection].join(' · ');
    $('confirm-envs').hidden = !all;
    $('confirm-proceed').textContent = t(all ? 'storage.confirm_empty' : 'storage.clean_selection');
    confirmDialog.showModal();
  }

  $('measure').onclick = () => {
    void run('storage.measuring', scanNow);
  };
  $('search').oninput = render;
  $('clean').onclick = () => {
    if (selection.size) ask(false);
  };
  $('clean-all').onclick = () => {
    if (scan?.canCleanAll) ask(true);
  };
  $('confirm-proceed').onclick = () => {
    confirmDialog.close();
    void run('storage.cleaning', () => clean(cleanAll));
  };
  onLanguageChange(() => {
    if (dialog.open) render();
  });
  render();
  return {
    open() {
      if (!dialog.open) dialog.showModal();
      // Measure on demand: opening is the demand, reopening reuses the figures.
      if (!scan && !flight) void run('storage.measuring', scanNow);
      else render();
      return true;
    },
  };
}

let panel;
export function openStorageDialog() {
  if (!isStorageAvailable()) return false;
  if (panel === undefined) panel = createPanel();
  return panel ? panel.open() : false;
}
