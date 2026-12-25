// The launcher of the Windows application: what the user has to install, the end of an update, and the
// restart of the server. Controlled answers only: no real application, no Studio.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const out = process.argv[2] || 'test-results/components';
await mkdir(out, { recursive: true });
const types = { js: 'text/javascript', css: 'text/css', png: 'image/png', html: 'text/html' };
const server = createServer(async (req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!['index.html', 'desktop.js', 'desktop.css', 'icon.png'].includes(name)) return res.writeHead(404).end();
  res.setHeader('Content-Type', types[name.split('.').at(-1)]);
  res.end(await readFile(join('desktop', name)));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await launchStudioBrowser({ channel: 'chrome' });

/** The commands of the application, over what the test decides in `window.native`. */
function application(native) {
  window.native = native;
  window.calls = [];
  const components = () => {
    const bash = window.native.missing !== 'bash_missing';
    const engine = window.native.missing !== 'engine_missing';
    return {
      ready: bash && engine,
      ...(bash && engine ? {} : { reason: window.native.missing }),
      serverUpdatePending: window.native.version !== '6.0.0',
      components: {
        engine: engine ? { status: 'ready', version: '0.10.10' } : { status: 'error', error: 'engine_missing' },
        python: { status: 'pending' },
        bash: bash ? { status: 'ready' } : { status: 'error', error: 'bash_missing' },
      },
    };
  };
  window.__TAURI__ = {
    core: {
      async invoke(name, args) {
        window.calls.push({ name, args });
        const { native } = window;
        if (name === 'desktop_state') return { version: '6.0.0', started: true, imported: true, autostart: true };
        if (name === 'desktop_start') {
          if (args.allowUnconfigured) return { port: 3088 };
          if (native.missing) throw `components_required:${native.missing}`;
          return { port: 3088, showUpdates: native.version !== '6.0.0' };
        }
        if (name === 'desktop_components') return components();
        if (name === 'desktop_update_status')
          return { managed: true, running: true, canRestart: true, activeRuns: native.runs || 0, version: native.version };
        if (name === 'desktop_update_operation') return { operation: native.operation || null, log: [] };
        if (name === 'desktop_server_restart') {
          native.version = '6.0.0';
          return { restarted: true, version: '6.0.0' };
        }
        return {};
      },
    },
  };
}

try {
  for (const locale of ['fr-FR', 'en-US']) {
    const say = (fr, en) => (locale.startsWith('fr') ? fr : en);
    const context = await browser.newContext({
      locale,
      colorScheme: say('dark', 'light'),
      viewport: { width: 660, height: 850 },
    });
    const errors = [];
    const open = async (native, path = '/') => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(application, native);
      await page.goto(url + path);
      const calls = (name) => page.evaluate((wanted) => window.calls.filter((call) => call.name === wanted), name);
      const $ = (id) => page.locator('#' + id);
      return { page, calls, $ };
    };

    // First start without Git for Windows: what is missing, where to get it, and Studio anyway.
    let { page, calls, $ } = await open({ version: '6.0.0', missing: 'bash_missing' });
    await expect($('title')).toHaveText(say('Il manque Git pour Windows', 'Git for Windows is missing'));
    await expect($('components-list').locator('li')).toHaveCount(3);
    await expect($('components-list').locator('[data-state="done"]')).toContainText('Prime Agent 0.10.10');
    await expect($('components-list').locator('[data-state="todo"]')).toContainText('Python');
    await expect($('components-list').locator('[data-state="failed"]')).toContainText('Git Bash');
    await expect($('components-git')).toHaveAttribute('href', /^https:\/\/git-scm\.com\//);
    await expect($('components-git')).toHaveClass('primary');
    await expect($('start')).toHaveClass('text-button');
    await expect($('progress')).toBeHidden();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(out, `git-missing-${locale}.png`), fullPage: true });
    await $('components-diagnose').click();
    await expect($('components-diagnose')).toBeEnabled();
    assert.equal((await calls('desktop_start')).length, 1, 'still missing: nothing opens');
    // Installed meanwhile: the same button opens Studio.
    await page.evaluate(() => (window.native.missing = null));
    await $('components-diagnose').click();
    await expect.poll(async () => (await calls('desktop_start')).length).toBe(2);
    assert.equal((await calls('desktop_start'))[1].args.allowUnconfigured, false);
    await page.close();

    ({ page, calls, $ } = await open({ version: '6.0.0', missing: 'bash_missing' }));
    await expect($('start')).toContainText(say('Plus tard', 'Later'));
    await $('start').click();
    await expect.poll(async () => (await calls('desktop_start')).at(-1).args.allowUnconfigured).toBe(true);
    await page.close();

    // Damaged files: the only answer is to install Studio again.
    ({ page, calls, $ } = await open({ version: '6.0.0', missing: 'engine_missing' }));
    await expect($('components-status')).toContainText(say('Réinstallez Studio', 'Reinstall Studio'));
    await expect($('components-git')).toBeHidden();
    await page.setViewportSize({ width: 390, height: 850 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.close();

    // The previous server still runs: explained, and restarted only once the user agrees.
    ({ page, calls, $ } = await open({ version: '5.1.0', runs: 1 }));
    await expect($('title')).toHaveText(say('Terminer la mise à jour du Studio', 'Finish the Studio update'));
    await expect($('server-state')).toContainText('5.1.0');
    await expect($('components-status')).toContainText(say('Redémarrez', 'Restart'));
    await page.screenshot({ path: join(out, `update-${locale}.png`), fullPage: true });
    await $('server-restart').click();
    await expect($('restart-cancel')).toBeFocused();
    await $('restart-cancel').click();
    assert.equal((await calls('desktop_server_restart')).length, 0);
    await $('server-restart').click();
    await $('restart-proceed').click();
    await expect($('server-agents')).toContainText(say('utilise maintenant', 'now using'));
    assert.deepEqual((await calls('desktop_server_restart'))[0].args, { force: true, cancelCurrent: false });
    await expect($('components-status')).toHaveText(say('Tout est prêt.', 'Everything is ready.'));
    await page.close();

    // Settings of the launcher: a download in progress is cancelled only once the user agrees.
    ({ page, calls, $ } = await open(
      { version: '6.0.0', operation: { kind: 'install', stage: 'downloading', terminal: false, cancellable: true } },
      '/?settings',
    ));
    await $('server-restart').click();
    await $('restart-cancel').click();
    assert.equal((await calls('desktop_server_restart')).length, 0);
    await $('server-restart').click();
    await $('restart-proceed').click();
    await expect.poll(async () => (await calls('desktop_server_restart')).length).toBe(1);
    assert.deepEqual((await calls('desktop_server_restart'))[0].args, { force: false, cancelCurrent: true });
    assert.equal((await calls('desktop_start')).length, 0);
    await page.close();

    // With Windows, in the background: nothing on screen, whatever is missing.
    ({ page, calls, $ } = await open({ version: '6.0.0', missing: 'bash_missing' }, '/?background'));
    await expect.poll(async () => (await calls('desktop_start')).length).toBe(1);
    assert.deepEqual((await calls('desktop_start'))[0].args, { allowUnconfigured: true, background: true });
    await expect($('components')).toBeHidden();
    await page.close();
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('Launcher UI passed in French and English: Git missing, damaged files, end of an update, restart.');
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
