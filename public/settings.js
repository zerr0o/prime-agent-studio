import { t as tr, translateKnown, translateDOM, onLanguageChange, bindText } from './i18n.js';
import { createDesktopUpdates } from './desktop-updates.js';
import { createInteractionSettings } from './interaction-settings.js';
import { createPersonalInstructions } from './personal-instructions.js';
import { createComputerPreferences } from './computer-preferences.js';
import { createVoiceSettings } from './voice-settings.js';
import { createSyncSettings } from './sync-settings.js';
import { createPublicApiSettings } from './api-settings.js';
import { createFilePreviewSettings } from './file-preview-settings.js';
import { isDesktopApp, registerUpdatesOpener } from './desktop-components.js';
import { isStorageAvailable, openStorageDialog } from './desktop-storage.js';

export function createSettings({
  api,
  getContext,
  openResources,
  copyText,
  toast,
  onStudioPreferences = () => {},
  onTagSettings = () => {},
  onVoiceSettings = () => {},
  getModels,
  openModelPicker,
  icon,
} = {}) {
  const $ = (id) => document.getElementById(id);
  const updates = createDesktopUpdates({ api, getContext });
  const interactions = createInteractionSettings({ api, getContext, onStudioPreferences });
  const personalInstructions = createPersonalInstructions({ api, getContext });
  const computerPreferences = createComputerPreferences({ api, getContext, getModels, openModelPicker });
  computerPreferences.start();
  const voiceSettings = createVoiceSettings({ api, getContext, onChanged: onVoiceSettings });
  voiceSettings.start();
  const syncSettings = createSyncSettings({ api, getContext, toast });
  const publicApi = createPublicApiSettings({ api, getContext, copyText, toast, icon });
  const filePreview = createFilePreviewSettings({ api, getContext });
  filePreview.start();
  // Storage opens its own window on demand: preferences never measure the cache.
  $('settings-storage').onclick = () => void openStorageDialog();
  const dialog = $('settings-dialog'),
    tabs = [...dialog.querySelectorAll('[data-settings-tab]')];
  if (window.__PRIME_STUDIO_DESKTOP__ === true) {
    const scope = dialog.querySelector('[data-i18n="settings.scope_browser"]');
    scope.dataset.i18n = 'settings.scope_desktop';
    bindText(scope, () => tr('settings.scope_desktop'));
  }
  let selected = 'appearance',
    network,
    busy = false,
    loading = false,
    generation = 0,
    system,
    setupUrl,
    httpsBusy = false;
  const node = (tag, className, message) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (message) bindText(element, () => tr(message));
    return element;
  };
  const button = (message, action, className = 'secondary-button') => {
    const element = node('button', className, message);
    element.type = 'button';
    element.onclick = action;
    return element;
  };
  const error = (id, value) => {
    $(id).hidden = !value;
    bindText($(id), () => translateKnown(value || ''));
  };
  function select(id, { focus = false, refresh = true } = {}) {
    selected = id;
    for (const tab of tabs) {
      const active = tab.dataset.settingsTab === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      $('settings-panel-' + tab.dataset.settingsTab).hidden = !active;
      if (active && focus) tab.focus();
      if (active && matchMedia('(max-width: 700px)').matches)
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (!refresh) return;
    if (id === 'remote' && !getContext().readOnly) void refreshNetwork();
    if (id === 'api' && !getContext().readOnly && !getContext().remote) void publicApi.refresh();
    if (id === 'sync' && !getContext().readOnly) void syncSettings.refresh();
    if (id === 'appearance' && !getContext().readOnly) void filePreview.refresh();
    if (id === 'tags' && !getContext().readOnly) onTagSettings($('settings-panel-tags'));
    if (id === 'system') {
      void refreshSystem();
      void refreshAutostart();
      void refreshPort();
    }
    if (id === 'updates') void updates.refresh();
    if (id === 'models') {
      void interactions.refreshDefault();
      void personalInstructions.refresh();
    }
    if (id === 'tools') {
      computerPreferences.update();
      void computerPreferences.refresh().catch(() => {});
      void voiceSettings.refresh();
    }
    if (id === 'notifications') void interactions.refreshNotifications();
  }
  for (const tab of tabs) tab.onclick = () => select(tab.dataset.settingsTab);
  const narrow = matchMedia('(max-width: 700px)');
  const orientation = () =>
    dialog
      .querySelector('.settings-nav')
      .setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  narrow.addEventListener('change', orientation);
  orientation();
  dialog.querySelector('.settings-nav').addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const visible = tabs.filter((tab) => !tab.hidden),
      index = visible.indexOf(document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? visible.length - 1
          : (index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + visible.length) %
            visible.length;
    select(visible[next].dataset.settingsTab, { focus: true });
  });
  function applyGating() {
    const context = getContext();
    for (const tab of tabs)
      tab.hidden =
        (context.readOnly && tab.dataset.settingsTab === 'tags') ||
        (context.readOnly && tab.dataset.settingsTab === 'models') ||
        (context.readOnly && tab.dataset.settingsTab === 'tools') ||
        ((context.readOnly || context.remote) && tab.dataset.settingsTab === 'api') ||
        (context.readOnly && tab.dataset.settingsTab === 'sync');
    if (tabs.find((tab) => tab.dataset.settingsTab === selected)?.hidden) selected = 'appearance';
    const unavailable = !context.projectCwd || context.readOnly;
    $('settings-skills').disabled = $('settings-prompts').disabled = unavailable;
    bindText($('settings-resource-note'), () =>
      tr(unavailable ? 'settings.choose_project' : 'settings.resources_scope'),
    );
    $('settings-logs-row').hidden = context.readOnly || context.nativeFileOpen === false;
    // Local desktop only: a remote browser has no cache to measure here.
    $('settings-storage-row').hidden = context.readOnly === true || !isStorageAvailable();
    try { filePreview.render(); } catch {}
  }
  /** The only way in, whoever asks: the button, the sync footer, an update, the tray or quitting. */
  function open(tab = selected) {
    selected = tab;
    if (!dialog.open) dialog.showModal();
    applyGating();
    select(selected);
  }
  /** The rights or the project changed: what is being typed stays. */
  function refreshContext() {
    if (!dialog.open) return;
    applyGating();
    select(selected, { refresh: false });
  }
  // This event comes late: the window may already be open again.
  dialog.addEventListener('close', () => {
    if (!dialog.open) generation++;
  });
  $('settings-skills').onclick = () => openResources('skill');
  $('settings-prompts').onclick = () => openResources('prompt');

  function controlsDisabled(value) {
    $('network-refresh').disabled = value;
    for (const input of $('network-content').querySelectorAll('input, select, button'))
      input.disabled = value || input.dataset.unavailable === 'true';
    $('network-read-only').disabled = value;
    $('open-remote-access').disabled = busy;
    $('network-content').setAttribute('aria-busy', String(value));
  }
  function renderNetwork() {
    if (!network) return;
    const expanded = new Set(
      [...$('network-content').querySelectorAll('details[open]')].map((item) => item.dataset.channel),
    );
    const content = document.createDocumentFragment();
    for (const channel of network.channels) {
      const card = node('div', 'network-card'),
        heading = node('div', 'network-heading'),
        title = node('div');
      const label = node('label', '', 'settings.' + channel.kind);
      label.htmlFor = 'network-' + channel.kind;
      title.append(label, node('p', 'network-description', 'settings.' + channel.kind + '_note'));
      heading.append(title);
      const state = node('span', 'network-state', 'settings.status_' + channel.status);
      state.dataset.status = channel.status;
      if (channel.kind !== 'https') {
        const toggle = node('input', 'switch');
        toggle.id = label.htmlFor;
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.checked = channel.enabled;
        toggle.dataset.unavailable = String(!channel.addresses.length && !channel.enabled);
        toggle.disabled = toggle.dataset.unavailable === 'true';
        const control = node('div', 'network-toggle');
        control.append(state, toggle);
        heading.append(control);
        card.append(heading);
        const details = node('details', 'network-advanced');
        details.dataset.channel = channel.kind;
        details.open = expanded.has(channel.kind);
        details.append(node('summary', '', 'settings.connection_options'));
        const fields = node('div', 'network-fields');
        const addressLabel = node('label', '', 'settings.interface'),
          address = node('select');
        address.id = 'network-address-' + channel.kind;
        addressLabel.htmlFor = address.id;
        for (const item of channel.addresses)
          address.add(new Option(`${item.name} · ${item.address}`, item.address));
        if (channel.addresses.some((item) => item.address === channel.host)) address.value = channel.host;
        address.disabled = !channel.addresses.length;
        address.dataset.unavailable = String(address.disabled);
        const portLabel = node('label', '', 'settings.port'),
          port = node('input');
        port.id = 'network-port-' + channel.kind;
        portLabel.htmlFor = port.id;
        port.type = 'number';
        port.required = true;
        port.min = '1024';
        port.max = '65535';
        port.step = '1';
        port.value = channel.port;
        const save = (enabled) => {
          toggle.checked = channel.enabled;
          if (enabled && !port.reportValidity()) return;
          void changeNetwork({
            channel: channel.kind,
            enabled,
            host: address.value,
            port: Number(port.value),
          });
        };
        toggle.onchange = () => save(toggle.checked);
        const apply = button('settings.apply', () => save(true));
        apply.dataset.unavailable = String(!channel.addresses.length);
        apply.disabled = !channel.addresses.length;
        const addressGroup = node('div'),
          portGroup = node('div');
        addressGroup.append(addressLabel, address);
        portGroup.append(portLabel, port);
        fields.append(addressGroup, portGroup, apply);
        details.append(fields, node('p', 'settings-footnote', 'settings.port_note'));
        if (!channel.addresses.length)
          card.append(node('p', 'network-hint', 'settings.' + channel.kind + '_missing'));
        if (channel.error) {
          const problem = node('p', 'network-problem');
          bindText(problem, () => translateKnown(channel.error));
          card.append(problem);
        }
        if (channel.url) card.append(connection(channel));
        card.append(details);
      } else {
        const toggle = node('input', 'switch');
        toggle.id = 'network-https';
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.checked = channel.enabled;
        const control = node('div', 'network-toggle');
        control.append(state, toggle);
        heading.append(control);
        card.append(heading);
        const details = node('details', 'network-advanced');
        details.dataset.channel = 'https';
        details.open = expanded.has('https');
        details.append(node('summary', '', 'settings.connection_options'));
        const fields = node('div', 'network-fields https-fields');
        const portGroup = node('div'),
          portLabel = node('label', '', 'https.local_port'),
          port = node('input');
        port.id = 'network-port-https';
        portLabel.htmlFor = port.id;
        port.type = 'number';
        port.required = true;
        port.min = '1024';
        port.max = '65535';
        port.value = channel.port || 3090;
        const apply = (enabled = true) => {
          toggle.checked = channel.enabled;
          if (enabled && !port.reportValidity()) return;
          void changeNetwork({ channel: 'https', enabled, port: Number(port.value) });
        };
        toggle.onchange = () => apply(toggle.checked);
        portGroup.append(portLabel, port);
        fields.append(
          portGroup,
          button('settings.apply', () => apply()),
        );
        details.append(fields, node('p', 'settings-footnote', 'https.port_note'));
        if (httpsBusy) card.append(node('p', 'https-progress', 'https.activating'));
        if (setupUrl) {
          const guidance = node('div', 'https-guidance');
          guidance.setAttribute('role', 'status');
          guidance.append(node('p', '', 'https.approval_note'));
          const actions = node('div', 'network-link-actions'),
            link = node('a', 'secondary-button', 'https.open_tailscale');
          link.href = setupUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          actions.append(
            link,
            button('https.retry', () => apply()),
          );
          guidance.append(actions);
          card.append(guidance);
        } else if (!channel.enabled) card.append(node('p', 'network-hint', 'https.intro'));
        if (channel.url) card.append(connection(channel));
        if (channel.error) {
          const p = node('p', 'network-problem');
          bindText(p, () => translateKnown(channel.error));
          card.append(p);
        }
        if (channel.enabled && channel.status === 'error') card.append(button('https.retry', () => apply()));
        if (!channel.fixedPort) card.append(details);
      }
      content.append(card);
    }
    $('network-content').replaceChildren(content);
    $('network-security').hidden = !network.configured;
    $('network-read-only').value = String(network.readOnly);
    controlsDisabled(busy);
  }
  function connection(channel) {
    const row = node('div', 'network-connection'),
      address = node('code', 'network-url');
    address.textContent = channel.url;
    const actions = node('div', 'network-link-actions');
    actions.append(
      button('settings.copy_link', () => void copyText(channel.url)),
      button('settings.qr', () => void showQr(channel)),
    );
    row.append(address, actions);
    return row;
  }
  async function refreshNetwork({ silent = false } = {}) {
    if (getContext().readOnly) return;
    if (getContext().readOnly || busy || loading) return;
    loading = true;
    const turn = generation;
    if (!silent) {
      error('network-error');
      controlsDisabled(true);
    }
    try {
      const next = await api('/api/remote-access/network');
      if (turn !== generation) return;
      const changed = JSON.stringify(network) !== JSON.stringify(next);
      network = next;
      if (changed || !silent) renderNetwork();
      error('network-error');
    } catch (e) {
      if (turn === generation) {
        if (!network) $('network-content').replaceChildren();
        error('network-error', e.message);
      }
    } finally {
      loading = false;
      if (turn === generation) controlsDisabled(busy);
      else if (dialog.open && selected === 'remote') void refreshNetwork();
    }
  }
  async function changeNetwork(body) {
    if (busy || !network || getContext().readOnly) return;
    busy = true;
    httpsBusy = body.channel === 'https' && body.enabled;
    if (body.channel === 'https') setupUrl = undefined;
    // Keep the form values while displaying progress for the potentially slower Serve setup.
    if (httpsBusy) {
      const progress = node('p', 'https-progress', 'https.activating');
      progress.setAttribute('role', 'status');
      $('network-https')?.closest('.network-card').append(progress);
    }
    controlsDisabled(true);
    error('network-error');
    try {
      const next = await api('/api/remote-access/network', {
        method: 'POST',
        body: { ...body, revision: network.revision },
      });
      const { generatedCode, ...state } = next;
      network = state;
      httpsBusy = false;
      if (generatedCode) {
        $('network-generated-code').textContent = generatedCode;
        $('network-new-code').hidden = false;
      }
      renderNetwork();
      if (generatedCode && dialog.open && selected === 'remote') $('network-copy-code').focus();
      toast(() =>
        tr(
          body.channel === 'permissions'
            ? 'settings.permissions_saved'
            : body.channel === 'https' && body.enabled
              ? 'https.saved'
              : 'settings.network_saved',
        ),
      );
    } catch (e) {
      httpsBusy = false;
      try {
        const link = new URL(e.setupUrl);
        if (
          link.protocol === 'https:' &&
          link.hostname === 'login.tailscale.com' &&
          !link.port &&
          !link.username &&
          !link.password
        )
          setupUrl = link.href;
      } catch {}
      // Keep the last working controls; refresh a conflict so the next action is deliberate.
      try {
        network = await api('/api/remote-access/network');
      } catch {}
      renderNetwork();
      error('network-error', e.message);
    } finally {
      busy = false;
      httpsBusy = false;
      controlsDisabled(false);
    }
  }
  $('network-refresh').onclick = () => void refreshNetwork();
  $('network-read-only').onchange = () => {
    const readOnly = $('network-read-only').value === 'true';
    $('network-read-only').value = String(network.readOnly);
    void changeNetwork({ channel: 'permissions', readOnly });
  };
  $('network-copy-code').onclick = () => void copyText($('network-generated-code').textContent);
  $('network-dismiss-code').onclick = () => {
    $('network-generated-code').textContent = '';
    $('network-new-code').hidden = true;
  };
  setInterval(() => {
    if (
      dialog.open &&
      selected === 'remote' &&
      document.visibilityState === 'visible' &&
      !$('network-content').contains(document.activeElement)
    )
      void refreshNetwork({ silent: true });
  }, 8000);

  const qrDialog = node('dialog', 'modal settings-qr');
  qrDialog.id = 'settings-qr-dialog';
  qrDialog.setAttribute('aria-labelledby', 'settings-qr-title');
  const qrHeading = node('div', 'modal-heading'),
    qrTitle = node('h2', '', 'settings.qr_title');
  qrTitle.id = 'settings-qr-title';
  const qrClose = button('ui.fermer', () => qrDialog.close(), 'secondary-button');
  qrHeading.append(qrTitle, qrClose);
  const qrStatus = node('p'),
    qrImage = node('img'),
    qrUrl = node('code', 'network-url');
  qrImage.width = qrImage.height = 256;
  qrImage.alt = '';
  qrDialog.append(qrHeading, qrStatus, qrImage, qrUrl, node('p', 'settings-footnote', 'settings.qr_note'));
  document.body.append(qrDialog);
  let qrGeneration = 0;
  qrDialog.addEventListener('close', () => {
    qrGeneration++;
    qrImage.removeAttribute('src');
  });
  async function showQr(channel) {
    const turn = ++qrGeneration;
    qrImage.hidden = true;
    qrUrl.textContent = '';
    bindText(qrStatus, () => tr('settings.loading'));
    qrDialog.showModal();
    try {
      const result = await api('/api/remote-access/qr?channel=' + channel.kind);
      if (turn !== qrGeneration) return;
      qrImage.src = result.image;
      qrImage.hidden = false;
      qrUrl.textContent = result.url;
      bindText(qrStatus, () =>
        tr(channel.kind === 'lan' ? 'settings.qr_scan_lan' : 'settings.qr_scan_tailscale'),
      );
    } catch (e) {
      if (turn === qrGeneration) bindText(qrStatus, () => translateKnown(e.message));
    }
  }
  async function refreshSystem() {
    const turn = generation;
    error('settings-system-error');
    system = undefined;
    try {
      const context = getContext();
      system = context.readOnly ? { runtime: context.version, remote: true } : await api('/api/system');
      if (turn !== generation) return;
      const list = $('settings-system-info');
      list.replaceChildren();
      const values = [
        ['settings.studio_version', system.studio],
        [
          'settings.engine',
          system.runtime?.available ? tr('settings.available') : tr('settings.unavailable'),
        ],
        ['settings.engine_version', system.runtime?.version],
        ['settings.running', system.activeRuns],
        ['settings.node', system.node],
      ];
      for (const [label, value] of values)
        if (value !== undefined && value !== null) {
          const dt = node('dt', '', label),
            dd = node('dd');
          dd.textContent = String(value);
          list.append(dt, dd);
        }
    } catch (e) {
      if (turn === generation) error('settings-system-error', e.message);
    }
  }
  async function refreshAutostart() {
    const row = $('settings-autostart-row');
    const input = $('settings-autostart');
    if (!row || !input) return;
    if (!isDesktopSettingAvailable()) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    input.disabled = true;
    let known = false;
    try {
      const state = await window.__TAURI__.core.invoke('desktop_state');
      known = typeof state?.autostart === 'boolean';
      if (known) input.checked = state.autostart;
    } catch {
      // Keep the last value, but do not present an unreadable setting as on or off.
    } finally {
      input.indeterminate = !known;
      input.disabled = !known;
      const note = row.querySelector('p[data-i18n]');
      if (note) {
        const key = known ? 'settings.autostart_note' : 'settings.autostart_unavailable';
        note.dataset.i18n = key;
        bindText(note, () => tr(key));
      }
    }
  }
  // desktop-port:start — pure helpers (no DOM), covered by test/desktop-port-settings.test.mjs.
  function parseDesktopPort(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,5}$/.test(text)) return null;
    const port = Number(text);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }
  function desktopPortErrorKey(code) {
    const reason = String(code ?? '');
    for (const [token, key] of [
      ['port_invalid', 'settings.port_invalid'],
      ['port_env_override', 'settings.port_env_override'],
      ['port_unavailable', 'settings.port_unavailable'],
      ['server_not_managed', 'settings.port_not_managed'],
      ['server_stop_failed', 'settings.port_stop_failed'],
      ['port_save_failed', 'settings.port_save_failed'],
      ['update_busy', 'settings.port_busy'],
    ])
      if (reason.includes(token)) return key;
    return '';
  }
  // desktop-port:end
  function isDesktopSettingAvailable() {
    try {
      const context = getContext();
      // Desktop-only Tauri bridge: remote browsers never have it, so they stay hidden.
      if (context?.readOnly === true) return false;
    } catch {
      return false;
    }
    return isDesktopApp();
  }
  function portStatus(message) {
    const node = $('settings-port-status');
    if (!node) return;
    if (!message) {
      node.hidden = true;
      bindText(node, () => '');
      return;
    }
    node.hidden = false;
    bindText(node, message);
  }
  function portEffectiveUrl(port) {
    return `http://127.0.0.1:${port}/`;
  }
  async function refreshPort() {
    const row = $('settings-port-row');
    const input = $('settings-port');
    const apply = $('settings-port-apply');
    if (!row || !input || !apply) return;
    if (!isDesktopSettingAvailable()) {
      row.hidden = true;
      portStatus(null);
      return;
    }
    row.hidden = false;
    input.disabled = true;
    apply.disabled = true;
    error('settings-system-error');
    try {
      const state = await window.__TAURI__.core.invoke('desktop_port_state');
      const port = Number(state?.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port_unavailable');
      input.value = String(port);
      const envOverride = state?.envOverride === true;
      const movedFrom = Number(state?.movedFrom);
      const moved = Number.isInteger(movedFrom) && movedFrom >= 1 && movedFrom <= 65535 && movedFrom !== port;
      input.disabled = envOverride;
      apply.disabled = envOverride;
      if (envOverride) portStatus(() => tr('settings.port_env_override'));
      else if (moved)
        portStatus(
          () =>
            `${tr('settings.port_fallback', { preferred: movedFrom, port })} ${tr('settings.port_effective', { url: portEffectiveUrl(port) })}`,
        );
      else portStatus(() => tr('settings.port_effective', { url: portEffectiveUrl(port) }));
    } catch (e) {
      input.disabled = false;
      apply.disabled = false;
      const key = desktopPortErrorKey(e?.message);
      error('settings-system-error', key || String(e?.message || e));
      portStatus(null);
    }
  }
  function confirmPortRestart(port, activeRuns) {
    const dialog = $('studio-update-confirm');
    const title = $('studio-update-confirm-title');
    const note = $('studio-update-confirm-note');
    const cancel = $('studio-update-cancel');
    const proceed = $('studio-update-proceed');
    if (!dialog || !title || !note || !cancel || !proceed) return Promise.resolve(false);
    if (dialog.open) return Promise.resolve(false);
    bindText(title, () => tr('settings.port_agents_title'));
    bindText(note, () =>
      [
        tr('settings.port_agents_note', { port }),
        activeRuns == null
          ? ''
          : activeRuns
            ? tr('updates.confirm_agents', { count: activeRuns })
            : tr('updates.no_agents'),
      ]
        .filter(Boolean)
        .join(' '),
    );
    bindText(proceed, () => tr('settings.port_apply'));
    return new Promise((resolve) => {
      dialog.returnValue = '';
      cancel.onclick = () => dialog.close('cancel');
      proceed.onclick = () => dialog.close('proceed');
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'proceed'), { once: true });
      dialog.showModal();
      cancel.focus();
    });
  }
  async function applyPort() {
    const input = $('settings-port');
    const apply = $('settings-port-apply');
    if (!input || !apply || !isDesktopSettingAvailable()) return;
    error('settings-system-error');
    const port = parseDesktopPort(input.value);
    if (port === null) {
      error('settings-system-error', 'settings.port_invalid');
      return;
    }
    input.disabled = true;
    apply.disabled = true;
    // The server stop may take seconds: show busy status, not a silent disabled control.
    portStatus(() => tr('settings.port_applying'));
    let restarted = false;
    let sameNotice = false;
    // Requested-port failures stay prominent with the requested value kept
    // for correction; a stale startup fallback notice must never replace them.
    let problem = '';
    const fail = (key, raw) => {
      problem = key ? tr(key) : String(raw);
      error('settings-system-error', key || String(raw));
      portStatus(() => problem);
    };
    const settleNoop = (result) =>
      // No-op without a reason: already on this port, nothing restarts.
      Boolean(result && result.changed === false && !result.reason);
    try {
      // Always an explicit initial confirmation before any stop/restart,
      // even with no known active runs.
      const knownRuns = system && system.activeRuns != null ? Number(system.activeRuns) : null;
      if (!(await confirmPortRestart(port, Number.isFinite(knownRuns) ? knownRuns : null))) {
        return;
      }
      const attempt = async (force) =>
        window.__TAURI__.core.invoke('desktop_port_set', { port, force });
      const first = await attempt(false);
      if (first?.changed === true) {
        restarted = true;
        portStatus(() => tr('settings.port_restarting'));
        return;
      }
      if (settleNoop(first)) {
        sameNotice = true;
        return;
      }
      if (first?.reason === 'agents_running') {
        const activeRuns = Number(first?.activeRuns ?? system?.activeRuns) || 0;
        // Second, explicit confirmation to force past active agents.
        if (!(await confirmPortRestart(port, activeRuns))) {
          return;
        }
        const retry = await attempt(true);
        if (retry?.changed === true) {
          restarted = true;
          portStatus(() => tr('settings.port_restarting'));
          return;
        }
        if (settleNoop(retry)) {
          sameNotice = true;
          return;
        }
        if (retry?.reason) fail(desktopPortErrorKey(retry.reason) || String(retry.reason));
        else fail('settings.port_busy');
        return;
      }
      if (first?.reason) fail(desktopPortErrorKey(first.reason) || String(first.reason));
      else fail('settings.port_busy');
    } catch (e) {
      const message = String(e?.message || e);
      // A thrown agents_running is a refusal, never a silent proceed.
      if (message.includes('agents_running')) {
        const activeRuns = Number(system?.activeRuns) || 0;
        if (await confirmPortRestart(port, activeRuns)) {
          try {
            const retry = await window.__TAURI__.core.invoke('desktop_port_set', { port, force: true });
            if (retry?.changed === true) {
              restarted = true;
              portStatus(() => tr('settings.port_restarting'));
              return;
            }
            if (settleNoop(retry)) {
              sameNotice = true;
              return;
            }
            if (retry?.reason) fail(desktopPortErrorKey(retry.reason) || String(retry.reason));
            else fail('settings.port_busy');
          } catch (retryError) {
            const retryMessage = String(retryError?.message || retryError);
            fail(desktopPortErrorKey(retryMessage) || retryMessage);
          }
        }
      } else fail(desktopPortErrorKey(message) || message);
    } finally {
      // A requested restart keeps its notice with disabled controls; a
      // failure keeps the requested value with its notice. Only cancels and
      // the benign no-op re-read the persisted state.
      if (restarted || problem) {
        if (problem) {
          input.disabled = false;
          apply.disabled = false;
        }
        return;
      }
      await refreshPort();
      if (sameNotice) portStatus(() => tr('settings.port_same'));
    }
  }
  const portApply = $('settings-port-apply');
  if (portApply) portApply.onclick = () => void applyPort();
  const autostartInput = $('settings-autostart');
  if (autostartInput) {
    autostartInput.onchange = async () => {
      if (!isDesktopSettingAvailable()) {
        $('settings-autostart').checked = !$('settings-autostart').checked;
        return;
      }
      const input = $('settings-autostart');
      const wanted = input.checked;
      input.disabled = true;
      error('settings-system-error');
      try {
        await window.__TAURI__.core.invoke('desktop_autostart', { enabled: wanted });
        error('settings-system-error');
      } catch (e) {
        input.checked = !wanted;
        error('settings-system-error', e?.message || 'settings.autostart_error');
      } finally {
        input.disabled = false;
      }
    };
  }
  $('settings-copy-diagnostics').onclick = async () => {
    await refreshSystem();
    if (system)
      void copyText(
        JSON.stringify(
          {
            studio: system.studio,
            node: system.node,
            platform: system.platform,
            engine: { available: system.runtime?.available, version: system.runtime?.version },
            activeRuns: system.activeRuns,
          },
          null,
          2,
        ),
      );
  };
  $('settings-open-logs').onclick = async () => {
    const control = $('settings-open-logs');
    control.disabled = true;
    try {
      await api('/api/system/logs', { method: 'POST', body: {} });
    } catch (e) {
      error('settings-system-error', e.message);
    } finally {
      control.disabled = false;
    }
  };
  // Text bindings update in place, preserving open connection options and unsaved fields.
  onLanguageChange(() => {
    if (dialog.open && selected === 'system') void refreshSystem();
  });
  translateDOM(dialog);
  registerUpdatesOpener(() => open('updates'));
  // The Windows application calls it from the notification area.
  window.__PRIME_STUDIO_OPEN_PREFERENCES__ = (tab = 'updates') => open(tab);
  if (new URLSearchParams(location.search).get('settings') === 'updates') {
    open('updates');
    const url = new URL(location.href);
    url.searchParams.delete('settings');
    history.replaceState(null, '', url);
  }
  // Refresh autostart visibility once context is known, without overriding the system tab state.
  void refreshAutostart().catch(() => {});
  return { open, refreshContext, updates };
}
