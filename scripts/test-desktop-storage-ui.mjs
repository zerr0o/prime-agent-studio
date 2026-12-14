import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createStabilityFixture } from './fixtures/session-stability.mjs';

// Storage preferences UI: isolated Studio on a random port, mocked native
// bridge, synthetic uv cache figures. No real cache, no real uv, no path and
// no personal data ever reaches this panel.
const SHOTS = process.env.STUDIO_STORAGE_SHOTS || '.local/storage-ui';
// Captures of the scrolled-list regression, kept apart from the main gallery.
const DEEP_SHOTS = process.env.STUDIO_STORAGE_DEEP_SHOTS || SHOTS;
// name, estimated gain (GiB), apparent size (GiB). Deliberately unsorted: the
// panel owns the "biggest gain first" ranking.
const PACKAGES = [
  ['scipy', 0.48, 0.63],
  ['torch', 13.97, 21.4],
  ['numpy', 0.19, 0.28],
  ['nvidia-cudnn-cu12', 2.41, 3.08],
  ['tensorrt-cu13-libs', 3.6, 5.12],
  ['triton', 1.68, 2.11],
  ['tensorflow', 2.05, 4.26],
  ['opencv-python', 0.85, 1.14],
  ['pandas', 0.21, 0.34],
  ['nvidia-cublas-cu12', 1.22, 1.9],
  ['transformers', 0.62, 0.77],
];
const TEXT = {
  'fr-FR': {
    open: 'Ouvrir',
    title: 'Stockage',
    apparent: 'Taille apparente',
    none: 'Aucun paquet sélectionné',
    selected: '2 paquets sélectionnés · gain estimé 17,57 Gio',
    clean: 'Supprimer la sélection',
    confirm: 'Supprimer 2 paquets du cache uv ?',
    confirmAll: 'Vider tout le cache uv ?',
    cancel: 'Annuler',
    proceed: 'Supprimer la sélection',
    cleaned: 'Nettoyage terminé',
    busy: 'Cache uv en cours d’utilisation',
    changed: 'Le cache a changé depuis la mesure',
    empty: 'Le cache uv est vide.',
    gain: '13,97 Gio',
    logical: '61,82 Gio',
    allocated: '44,94 Gio',
    reclaimable: '27,28 Gio',
    count: '11 paquets',
  },
  'en-US': {
    open: 'Open',
    title: 'Storage',
    apparent: 'Apparent size',
    none: 'No package selected',
    selected: '2 packages selected · estimated gain 17.57 GiB',
    clean: 'Delete selection',
    confirm: 'Delete 2 packages from the uv cache?',
    confirmAll: 'Empty the whole uv cache?',
    cancel: 'Cancel',
    proceed: 'Delete selection',
    cleaned: 'Cleanup done',
    busy: 'The uv cache is in use',
    changed: 'The cache changed since the measurement',
    empty: 'The uv cache is empty.',
    gain: '13.97 GiB',
    logical: '61.82 GiB',
    allocated: '44.94 GiB',
    reclaimable: '27.28 GiB',
    count: '11 packages',
  },
};

// Native adapter under test: desktop_storage_scan / desktop_storage_clean only.
// Totals shrink by the gain actually removed, so the second measurement stays
// coherent with the first one.
const MOCK = (seed) => {
  window.__PRIME_STUDIO_DESKTOP__ = true;
  const gib = (value) => Math.round(value * 1024 ** 3);
  window.storageFixture = {
    calls: [],
    failure: '',
    canCleanAll: seed.canCleanAll !== false,
    revision: 1,
    logical: 61.82,
    allocated: 44.94,
    packages: seed.packages.map(([name, reclaimable, logical]) => ({ name, reclaimable, logical })),
  };
  // Deterministic pauses released by the test itself: a held command records
  // its call, then waits for storageRelease. No timer, so every busy phase is
  // observable exactly where it happens.
  const held = {};
  window.storageHold = (command) => {
    held[command] = {};
    held[command].wait = new Promise((open) => {
      held[command].open = open;
    });
  };
  window.storageRelease = (command) => {
    held[command]?.open();
    delete held[command];
  };
  const snapshot = () => {
    const f = window.storageFixture;
    const reclaimable = f.packages.reduce((total, entry) => total + entry.reclaimable, 0);
    return {
      revision: 'rev-' + f.revision,
      logical: gib(f.logical),
      allocated: gib(f.allocated),
      reclaimable: gib(reclaimable),
      canCleanAll: f.canCleanAll,
      packages: f.packages.map((entry) => ({
        name: entry.name,
        logical: gib(entry.logical),
        reclaimable: gib(entry.reclaimable),
      })),
    };
  };
  window.__TAURI__ = {
    core: {
      Channel: class {},
      invoke: async (command, args) => {
        const f = window.storageFixture;
        if (command === 'desktop_storage_scan' || command === 'desktop_storage_clean')
          f.calls.push({ command, args: args ?? null });
        if (held[command]) await held[command].wait;
        if (command === 'desktop_storage_scan') {
          if (f.scanFailure) throw f.scanFailure;
          return snapshot();
        }
        if (command === 'desktop_storage_clean') {
          if (f.failure) {
            const failure = f.failure;
            f.failure = '';
            // A stale revision really did change the cache: the panel must
            // re-measure before the user retries.
            if (failure === 'storage_changed') f.revision += 1;
            throw failure;
          }
          const removed = args.all ? f.packages : f.packages.filter((e) => args.packages.includes(e.name));
          const gain = removed.reduce((total, entry) => total + entry.reclaimable, 0);
          f.packages = f.packages.filter((entry) => !removed.includes(entry));
          f.logical = args.all ? 0 : Number((f.logical - gain).toFixed(2));
          f.allocated = args.all ? 0 : Number((f.allocated - gain).toFixed(2));
          if (args.all) f.canCleanAll = false;
          f.revision += 1;
          return null;
        }
        if (command === 'desktop_update_status')
          return {
            appVersion: '4.6.0',
            version: '4.6.0',
            running: true,
            managed: true,
            ownership: 'managed',
            canRestart: true,
            canStop: true,
            activeRuns: 0,
          };
        if (command === 'desktop_update_operation') return { operation: null };
        if (command === 'desktop_components') return { ready: true, components: {} };
        if (command === 'desktop_state') return { imported: true, started: true, version: '4.6.0' };
        if (command === 'desktop_port_state') return { port: 3088, envOverride: false, movedFrom: null };
        throw new Error('mocked-unavailable: ' + command);
      },
    },
  };
};

const calls = (page, command) =>
  page.evaluate(
    (command) => window.storageFixture.calls.filter((entry) => entry.command === command),
    command,
  );
const openSystemTab = async (page, url) => {
  await page.goto(url + '/');
  // A phone-width window keeps the sidebar, and Preferences with it, behind the menu.
  const menu = page.locator('#toggle-sidebar');
  if (await menu.isVisible()) await menu.click();
  await page.locator('#open-settings').click();
  await page.locator('#settings-tab-system').click();
};
const openStorage = async (page) => {
  await page.locator('#settings-storage').click();
  await expect(page.locator('#storage-dialog')).toBeVisible();
};
const names = (page) => page.locator('#storage-list .storage-name').allTextContents();

const fixture = await createStabilityFixture();
const browser = await launchStudioBrowser({ channel: 'chrome' });
await mkdir(SHOTS, { recursive: true });
await mkdir(DEEP_SHOTS, { recursive: true });
try {
  // Main pass, both languages: entry, on-demand measurement, search, explicit
  // selection, confirmation, cleanup, refusals.
  for (const locale of ['fr-FR', 'en-US']) {
    const words = TEXT[locale];
    const dark = locale === 'fr-FR';
    const context = await browser.newContext({
      locale,
      colorScheme: dark ? 'dark' : 'light',
      viewport: { width: 1180, height: 940 },
    });
    // Studio owns its theme: the stored choice, not the system scheme.
    await context.addInitScript((theme) => {
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme }));
    }, dark ? 'dark' : 'light');
    await context.addInitScript(MOCK, { packages: PACKAGES });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    // The entry sits in the System category, next to Studio components, and
    // preferences never measure anything on their own.
    await openSystemTab(page, fixture.url);
    await expect(page.locator('#settings-storage-row')).toBeVisible();
    await expect(page.locator('#settings-storage')).toContainText(words.open);
    assert.equal(
      await page.evaluate(() =>
        document
          .getElementById('settings-storage-row')
          .previousElementSibling.querySelector('label').textContent.trim(),
      ),
      locale === 'fr-FR' ? 'Composants du Studio' : 'Studio components',
    );
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 0);
    if (dark) {
      await page.locator('#settings-storage-row').evaluate((row) => row.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: `${SHOTS}/entry.png`, animations: 'disabled' });
    }

    // Opening is the demand: exactly one scan, three readable figures and the
    // shared-link explanation.
    await openStorage(page);
    await expect(page.locator('#storage-title')).toContainText(words.title);
    await expect.poll(async () => (await calls(page, 'desktop_storage_scan')).length).toBe(1);
    await expect(page.locator('#storage-logical')).toHaveText(words.logical);
    await expect(page.locator('#storage-allocated')).toHaveText(words.allocated);
    await expect(page.locator('#storage-reclaimable')).toHaveText(words.reclaimable);
    await expect(page.locator('.storage-note').first()).toContainText(
      locale === 'fr-FR' ? 'liens physiques' : 'Hard links',
    );
    await expect(page.locator('#storage-count')).toHaveText(words.count);

    // Biggest estimated gain first, whatever order the backend returned.
    const sorted = [...PACKAGES].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    assert.deepEqual(await names(page), sorted);
    await expect(page.locator('#storage-list li').first()).toContainText(words.gain);
    await expect(page.locator('#storage-list input').first()).toHaveAccessibleName(new RegExp(words.apparent));
    await expect(page.locator('.storage-detail').first()).toHaveText(dark ? '21,40 Gio' : '21.40 GiB');

    // Nothing is selected by default and the destructive action stays locked.
    assert.equal(await page.locator('#storage-list input:checked').count(), 0);
    await expect(page.locator('#storage-clean')).toBeDisabled();
    await expect(page.locator('#storage-selection')).toContainText(words.none);

    // Explicit selection of the two biggest packages: the amount reacts.
    await page.locator('#storage-list input').nth(0).check();
    await page.locator('#storage-list input').nth(1).check();
    await expect(page.locator('#storage-selection')).toHaveText(words.selected);
    await expect(page.locator('#storage-clean')).toBeEnabled();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${SHOTS}/${dark ? 'dark' : 'light'}.png`, animations: 'disabled' });

    // Search filters without dropping the selection.
    await page.locator('#storage-search').fill('nvidia');
    assert.deepEqual(await names(page), ['nvidia-cudnn-cu12', 'nvidia-cublas-cu12']);
    await expect(page.locator('#storage-selection')).toHaveText(words.selected);
    await page.locator('#storage-search').fill('zzz');
    await expect(page.locator('#storage-empty')).toBeVisible();
    await page.locator('#storage-search').fill('');
    assert.equal(await page.locator('#storage-list input:checked').count(), 2);

    // Confirmation is explicit, names the effect and warns about the cost.
    await page.locator('#storage-clean').click();
    await expect(page.locator('#storage-confirm')).toBeVisible();
    await expect(page.locator('#storage-confirm-title')).toHaveText(words.confirm);
    await expect(page.locator('#storage-confirm-note')).toContainText(
      locale === 'fr-FR' ? 'Gain estimé 17,57 Gio' : 'Estimated gain 17.57 GiB',
    );
    await expect(page.locator('#storage-confirm [autofocus]')).toBeFocused();
    await expect(page.locator('#storage-confirm [autofocus]')).toHaveCSS('outline-style', 'solid');
    await expect(page.locator('#storage-confirm-names')).toHaveText('torch · tensorrt-cu13-libs');
    await expect(page.locator('#storage-confirm-envs')).toBeHidden();
    await expect(page.locator('#storage-confirm')).toContainText(
      locale === 'fr-FR' ? 'retéléchargés' : 'downloaded again',
    );
    await expect(page.locator('#storage-confirm')).toContainText(
      locale === 'fr-FR' ? 'cache npm' : 'npm cache',
    );
    assert.equal(
      await page.evaluate(() => document.getElementById('storage-confirm').getAttribute('aria-describedby')),
      'storage-confirm-note',
    );
    await page.screenshot({ path: `${SHOTS}/${dark ? 'confirm' : 'confirm-light'}.png`, animations: 'disabled' });

    // Cancelling deletes nothing.
    await page.locator(`#storage-confirm button:has-text("${words.cancel}")`).click();
    await expect(page.locator('#storage-confirm')).toBeHidden();
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 0);

    // A refusal is reported and nothing else is attempted.
    await page.evaluate(() => {
      window.storageFixture.failure = 'storage_busy';
    });
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-error')).toContainText(words.busy);
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 1);
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 1);

    // Accepted cleanup: exact names, exact revision, no path, then a fresh
    // measurement that clears the selection.
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-status')).toContainText(words.cleaned);
    assert.deepEqual((await calls(page, 'desktop_storage_clean')).at(-1).args, {
      revision: 'rev-1',
      packages: ['torch', 'tensorrt-cu13-libs'],
      all: false,
    });
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 2);
    await expect(page.locator('#storage-reclaimable')).toHaveText(
      locale === 'fr-FR' ? '9,71 Gio' : '9.71 GiB',
    );
    await expect(page.locator('#storage-selection')).toContainText(words.none);
    assert.equal(await page.locator('#storage-list input:checked').count(), 0);
    assert.deepEqual(await names(page), sorted.slice(2));

    // Reopening reuses the figures: no second walk of the cache.
    await page.locator('#storage-dialog [data-close-dialog]').click();
    await expect(page.locator('#storage-dialog')).toBeHidden();
    await openStorage(page);
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 2);

    // A stale revision re-measures and keeps the explanation.
    await page.locator('#storage-list input').nth(0).check();
    await page.evaluate(() => {
      window.storageFixture.failure = 'storage_changed';
    });
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-error')).toContainText(words.changed);
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 3);

    // Full cleanup: all=true carries no package name.
    await page.locator('#storage-clean-all').click();
    await expect(page.locator('#storage-confirm-title')).toHaveText(words.confirmAll);
    await expect(page.locator('#storage-confirm-envs')).toBeVisible();
    await expect(page.locator('#storage-confirm-envs')).toContainText(
      locale === 'fr-FR' ? 'environnements uv temporaires' : 'Temporary uv environments',
    );
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-empty')).toContainText(words.empty);
    await expect(page.locator('#storage-clean-all')).toBeHidden();
    assert.deepEqual((await calls(page, 'desktop_storage_clean')).at(-1).args, {
      revision: 'rev-3',
      packages: [],
      all: true,
    });

    // Package names and byte counts only: no path, no project, no user folder.
    const shown = await page.locator('#storage-dialog').innerText();
    assert.ok(!/[A-Za-z]:\\|\/home\/|\/Users\/|AppData/.test(shown), shown);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Narrow window: the same panel stays usable and readable.
  {
    const context = await browser.newContext({
      locale: 'fr-FR',
      colorScheme: 'dark',
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await context.addInitScript(MOCK, { packages: PACKAGES });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openSystemTab(page, fixture.url);
    await openStorage(page);
    await expect(page.locator('#storage-logical')).toHaveText('61,82 Gio');
    await page.locator('#storage-list input').nth(0).check();
    await page.locator('#storage-list input').nth(1).check();
    await expect(page.locator('#storage-selection')).toHaveText(TEXT['fr-FR'].selected);
    await page.screenshot({ path: `${SHOTS}/narrow.png`, animations: 'disabled' });
    await page.locator('#storage-list input').nth(1).uncheck();
    await page.evaluate(() => { window.storageFixture.failure = 'storage_busy'; });
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-dialog')).toBeVisible();
    await expect(page.locator('#storage-error')).toContainText(TEXT['fr-FR'].busy);
    await expect(page.locator('#storage-error')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `${DEEP_SHOTS}/narrow-refusal.png`, animations: 'disabled' });
    assert.deepEqual(errors, []);
    await context.close();
  }

  // A backend that cannot empty everything hides the full cleanup action.
  {
    const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1180, height: 940 } });
    await context.addInitScript(MOCK, { packages: PACKAGES, canCleanAll: false });
    const page = await context.newPage();
    await openSystemTab(page, fixture.url);
    await openStorage(page);
    await expect(page.locator('#storage-clean-all')).toBeHidden();
    await expect(page.locator('#storage-clean')).toBeVisible();
    for (const reason of ['desktop_storage_scan not allowed. Command not found', 'storage_failed']) {
      await page.evaluate((error) => { window.storageFixture.scanFailure = error; }, reason);
      await page.locator('#storage-measure').click();
      await expect(page.locator('#storage-error')).toHaveText(
        'Mesure du cache impossible. Cette opération ne supprime aucun fichier.',
      );
      await expect(page.locator('#storage-logical')).toHaveText('—');
      await expect(page.locator('#storage-clean')).toBeDisabled();
    }
    await page.evaluate(() => { window.storageFixture.scanFailure = ''; });
    await page.locator('#storage-measure').click();
    await expect(page.locator('#storage-error')).toBeHidden();
    await expect(page.locator('#storage-logical')).toHaveText('61,82 Gio');
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 0);
    await context.close();
  }

  // Read-only desktop: no measurement surface at all.
  {
    const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1180, height: 940 } });
    await context.addInitScript(MOCK, { packages: PACKAGES });
    const page = await context.newPage();
    await page.route('**/api/bootstrap*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: { ...body, preferences: { ...body.preferences, readOnly: true } },
      });
    });
    await openSystemTab(page, fixture.url);
    await expect(page.locator('#settings-storage-row')).toBeHidden();
    assert.equal((await calls(page, 'desktop_storage_scan')).length, 0);
    await context.close();
  }

  // Remote browser without the native bridge: the entry never appears.
  {
    const page = await browser.newPage();
    await openSystemTab(page, fixture.url);
    await expect(page.locator('#settings-components-row')).toBeHidden();
    await expect(page.locator('#settings-storage-row')).toBeHidden();
    await page.close();
  }
  // Regression: one package checked near the bottom of a long list. The panel
  // locks the list while it works, so the only sign of life is the status line
  // and the refusal line. Both sit above a scrolled list: if they stay off
  // screen, the click looks dead and nothing can be checked any more.
  {
    const words = TEXT['fr-FR'];
    // 120 synthetic packages, distinct gains so the ranking is unambiguous.
    const many = Array.from({ length: 120 }, (_, index) => [
      `synthetic-pkg-${String(index + 1).padStart(3, '0')}`,
      Number((0.05 + index / 100).toFixed(2)),
      Number((0.09 + index / 50).toFixed(2)),
    ]);
    const context = await browser.newContext({
      locale: 'fr-FR',
      colorScheme: 'dark',
      viewport: { width: 1180, height: 940 },
    });
    await context.addInitScript(MOCK, { packages: many });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Every phase is captured before it is judged, so a failure still leaves
    // the evidence, and one run reports every blind phase instead of the first.
    const offscreen = [];
    const onScreen = async (selector, phase) => {
      await page.screenshot({ path: `${DEEP_SHOTS}/${phase}.png`, animations: 'disabled' });
      try {
        await expect(page.locator(selector)).toBeInViewport({ timeout: 2000 });
      } catch {
        offscreen.push(`${phase} → ${selector}`);
      }
    };

    await openSystemTab(page, fixture.url);
    await openStorage(page);
    await expect(page.locator('#storage-count')).toHaveText('120 paquets');

    // The eyes are at the end of the list, thousands of pixels below the
    // status line: one single box is checked there.
    const row = page.locator('#storage-list li').last();
    const box = row.locator('input');
    await box.check();
    const name = (await row.locator('.storage-name').textContent()).trim();
    assert.equal(await page.locator('#storage-list input:checked').count(), 1);
    await expect(page.locator('#storage-clean')).toBeEnabled();
    await expect(page.locator('#storage-selection')).toContainText('1 paquet sélectionné');

    // The confirmation opens on a single name, and cancelling keeps it checked.
    await page.locator('#storage-clean').click();
    await expect(page.locator('#storage-confirm')).toBeVisible();
    await expect(page.locator('#storage-confirm-names')).toHaveText(name);
    await page.screenshot({ path: `${DEEP_SHOTS}/confirm-single.png`, animations: 'disabled' });
    await page.locator(`#storage-confirm button:has-text("${words.cancel}")`).click();
    await expect(page.locator('#storage-confirm')).toBeHidden();
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 0);
    assert.equal(await page.locator('#storage-list input:checked').count(), 1);
    await expect(page.locator('#storage-clean')).toBeEnabled();

    // Accepted: the fixture holds the deletion, then the follow-up
    // measurement, so both busy phases are inspected without any timer.
    await page.evaluate(() => {
      window.storageHold('desktop_storage_clean');
      window.storageHold('desktop_storage_scan');
    });
    await box.scrollIntoViewIfNeeded();
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect.poll(async () => (await calls(page, 'desktop_storage_clean')).length).toBe(1);
    await expect(page.locator('#storage-clean')).toBeDisabled();
    await expect(page.locator('#storage-status')).not.toBeEmpty();
    await expect(page.locator('#storage-status')).toContainText('Vérification et nettoyage');
    await expect(page.locator('#storage-spinner')).toBeVisible();
    await expect(page.locator('#storage-elapsed')).toBeInViewport();
    await expect(page.locator('#storage-elapsed')).toHaveText(/^[1-9]\d* s$/);
    await onScreen('#storage-status', 'cleaning');

    // Deletion done, measurement still running: the panel is still working, so
    // it must still say so where the user is looking.
    await page.evaluate(() => window.storageRelease('desktop_storage_clean'));
    await expect.poll(async () => (await calls(page, 'desktop_storage_scan')).length).toBe(2);
    await expect(page.locator('#storage-clean')).toBeDisabled();
    await expect(page.locator('#storage-status')).not.toBeEmpty();
    await expect(page.locator('#storage-status')).toContainText('nouvelle mesure en cours');
    await onScreen('#storage-status', 'measuring');

    // Exactly one deletion request, carrying that one name and the revision of
    // the measurement it was built on.
    await page.evaluate(() => window.storageRelease('desktop_storage_scan'));
    await expect.poll(async () => page.locator('#storage-list input:checked').count()).toBe(0);
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 1);
    assert.deepEqual((await calls(page, 'desktop_storage_clean')).at(-1).args, {
      revision: 'rev-1',
      packages: [name],
      all: false,
    });
    await expect(page.locator('#storage-count')).toHaveText('119 paquets');
    await expect(page.locator('#storage-spinner')).toBeHidden();
    await expect(page.locator('#storage-status')).toContainText(words.cleaned);
    await onScreen('#storage-status', 'success');

    // The panel is usable again: another single box, deep in the list.
    const retry = page.locator('#storage-list li').last().locator('input');
    await retry.check();
    await expect(page.locator('#storage-clean')).toBeEnabled();

    // A refusal is the other silent case: nothing was deleted, the list comes
    // back, and the reason has to be read.
    await page.evaluate(() => {
      window.storageFixture.failure = 'storage_busy';
      window.storageHold('desktop_storage_clean');
    });
    await page.locator('#storage-clean').click();
    await page.locator('#storage-confirm-proceed').click();
    await expect(page.locator('#storage-clean')).toBeDisabled();
    await page.evaluate(() => window.storageRelease('desktop_storage_clean'));
    await expect(page.locator('#storage-error')).toContainText(words.busy);
    await expect(page.locator('#storage-spinner')).toBeHidden();
    await onScreen('#storage-error', 'refusal');
    await expect(page.locator('#storage-error')).toBeInViewport({ ratio: 1 });
    assert.equal((await calls(page, 'desktop_storage_clean')).length, 2);
    assert.equal(await page.locator('#storage-list input:checked').count(), 1);
    await expect(page.locator('#storage-clean')).toBeEnabled();

    assert.deepEqual(errors, []);
    assert.deepEqual(offscreen, [], 'nothing told the user, where the user was looking: ' + offscreen.join(' · '));
    await context.close();
  }

  console.log(
    'Storage preferences passed in FR/EN: desktop-only entry next to components, on-demand measurement, three figures with the shared-link note, gain-sorted searchable list, nothing selected by default, reactive amount, explicit confirmation with warnings, cancel, busy and stale-revision refusals, selective then full cleanup, cached reopen, no path shown, narrow window, read-only and browser fallback, plus one package deleted at the bottom of a 120-package list with both busy phases and a refusal kept on screen. Captures in ' +
      SHOTS +
      ' and ' +
      DEEP_SHOTS,
  );
} finally {
  await browser.close();
  await fixture.close();
}
