// Canvas mode, end to end in a real browser, on the sandbox of canvas-sandbox.mjs:
// made-up conversations, scripted agent, temporary folders, no model, no account.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-ui-'));
const captures = resolve('.local/canvas-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  page.on('dialog', (dialog) => {
    errors.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  const load = async () => {
    await page.goto(sandbox.url);
    await page.locator('.session-row').first().waitFor();
    await page.waitForFunction(() => document.querySelector('#connection-dot')?.className === 'status-dot');
  };
  const settle = () => page.waitForTimeout(900);
  const doc = () => page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.canvas')));
  const tabs = () =>
    page.locator('[data-dock-tab]').evaluateAll((nodes) => nodes.map((node) => node.dataset.dockTab));
  const row = (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`);
  const shown = async (id) => {
    for (let turn = 0; turn < 30 && !(await row(id).count()); turn++)
      await page
        .locator('.project-show-more', { hasText: 'Afficher plus' })
        .nth(turn % 3)
        .click({ timeout: 500 })
        .catch(() => {});
  };
  const pick = async (id) => {
    await shown(id);
    await row(id).click();
  };
  const card = (title) => page.locator('.canvas-window', { hasText: title });
  const place = (saved, id) => {
    const item = saved.items.find((entry) => entry.sessionId === id);
    const project = saved.projects.find((entry) => entry.cwd === item.cwd);
    return { x: project.x + item.x, y: project.y + item.y };
  };
  const zoom = () =>
    page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform).a);

  await load();
  const toggle = page.locator('#toggle-canvas');
  const inWindows = await toggle.boundingBox();
  assert.equal((await toggle.innerText()).trim(), 'Canvas');
  assert.ok(await toggle.getAttribute('title'));
  // Two tabs open before the first visit: the canvas starts with them only.
  await pick('demo-1-10');
  await pick('demo-1-7');
  await page.waitForFunction(() => document.querySelectorAll('.dock-tab.is-conversation').length === 3);
  const layoutBefore = await tabs();
  await toggle.click();
  await settle();
  const inCanvas = await toggle.boundingBox();
  assert.equal((await toggle.innerText()).trim(), 'Fenêtres');
  assert.deepEqual(inCanvas, inWindows);
  ok('The mode button is named in both modes and stays at the same place.');
  assert.deepEqual((await doc()).items.map((item) => item.sessionId).sort(), ['demo-1-10', 'demo-1-7']);
  assert.equal(await page.locator('.canvas-frame').count(), 1);
  assert.ok(await page.locator('#sidebar').isVisible());
  assert.equal(await page.locator('#dock-workspace').count(), 0);
  ok('First visit: the open tabs, one project frame, the sidebar still there.');

  const first = await doc();
  await pick('demo-1-8');
  await settle();
  let saved = await doc();
  assert.equal(saved.items.length, 3);
  for (const id of ['demo-1-10', 'demo-1-7']) assert.deepEqual(place(saved, id), place(first, id));
  const centered = async (locator) => {
    const [box, surface] = [await locator.boundingBox(), await page.locator('#canvas').boundingBox()];
    return Math.hypot(
      box.x + box.width / 2 - surface.x - surface.width / 2,
      box.y + box.height / 2 - surface.y - surface.height / 2,
    );
  };
  const third = page.locator('.canvas-window.is-active');
  assert.equal(await third.count(), 1);
  assert.ok((await centered(third)) < 3);
  assert.equal(await page.locator('.session-row.active').getAttribute('data-session-id'), 'demo-1-8');
  ok('A sidebar click adds the conversation, moves no other window, and the camera joins it.');
  await pick('demo-1-10');
  await settle();
  assert.equal((await doc()).items.length, 3);
  assert.ok((await centered(page.locator('.canvas-window.is-active'))) < 3);
  ok('A conversation already there is joined, never duplicated.');

  await page.click('#canvas-fit');
  await settle();
  const surface = await page.locator('#canvas').boundingBox();
  await shown('demo-2-5');
  await row('demo-2-5').scrollIntoViewIfNeeded();
  const source = await row('demo-2-5').boundingBox();
  await page.mouse.move(source.x + 40, source.y + 10);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 6 });
  await page.mouse.move(surface.x + surface.width - 260, 640, { steps: 6 });
  assert.equal(await page.locator('.canvas-ghost').count(), 1);
  await page.mouse.up();
  await settle();
  saved = await doc();
  assert.equal(saved.projects.length, 2);
  const dropped = await page.locator('.canvas-window.is-active').boundingBox();
  assert.ok(Math.abs(dropped.x + dropped.width / 2 - (surface.x + surface.width - 260)) < 3);
  assert.equal(await page.locator('.canvas-ghost').count(), 0);
  ok('Dragging from the sidebar places the conversation under the pointer, in its own project.');

  // On the background: inside a real window the wheel scrolls it.
  const under = { x: surface.x + 14, y: surface.y + 420 };
  const worldAt = () =>
    page.evaluate(({ x, y }) => {
      const world = document.querySelector('.canvas-world');
      const matrix = new DOMMatrix(getComputedStyle(world).transform);
      const box = document.querySelector('#canvas').getBoundingClientRect();
      return { x: (x - box.x - matrix.e) / matrix.a, y: (y - box.y - matrix.f) / matrix.a, z: matrix.a };
    }, under);
  await page.mouse.move(under.x, under.y);
  const before = await worldAt();
  for (let index = 0; index < 4; index++) await page.mouse.wheel(0, 120);
  await settle();
  const after = await worldAt();
  assert.ok(after.z < before.z * 0.6);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) * after.z < 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await settle();
  assert.ok((await zoom()) > after.z);
  assert.equal(await page.evaluate(() => devicePixelRatio), 1);
  ok('The wheel zooms around the pointer; Control and wheel too, without zooming the page.');

  for (const [label, wheel] of [
    ['closer', -240],
    ['from afar', 900],
  ]) {
    await page.click('#canvas-fit');
    await settle();
    const bar = await card('Corriger une erreur dans le panier (suite)').boundingBox();
    await page.mouse.move(bar.x + 40, bar.y + 10);
    for (let index = 0; index < 3; index++) await page.mouse.wheel(0, wheel / 3);
    await settle();
    const z = await zoom();
    if ((await page.locator('.canvas-world').getAttribute('data-level')) !== 'far') {
      // Taken in use first: only then does it follow the pointer.
      await page.mouse.click(bar.x + 40, bar.y + 10);
      await settle();
      const from = place(await doc(), 'demo-1-7');
      const box = await card('Corriger une erreur dans le panier (suite)').boundingBox();
      const grab = { x: box.x + 60, y: box.y + 14 };
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      await page.mouse.move(grab.x + 60, grab.y + 45, { steps: 5 });
      await page.mouse.up();
      await settle();
      const to = place(await doc(), 'demo-1-7');
      assert.ok(
        Math.hypot(to.x - from.x - 60 / z, to.y - from.y - 45 / z) < 3,
        `${label}: ${JSON.stringify([from, to, z])}`,
      );
    }
  }
  await page.click('#canvas-fit');
  await settle();
  ok('The window in use follows the pointer exactly, whatever the zoom.');

  // From afar the name of a project stays in front of its windows, moved or not.
  await page.mouse.move(under.x, under.y);
  while ((await page.locator('.canvas-world').getAttribute('data-level')) !== 'far') {
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(300);
  }
  await settle();
  const nameInFront = () =>
    page.locator('.canvas-frame-title', { hasText: 'Boutique en ligne' }).evaluate((node) => {
      const { x, y, width, height } = node.querySelector('.canvas-frame-name').getBoundingClientRect();
      const windows = [...document.querySelectorAll('.canvas-window')];
      // Windows ignore the pointer from afar: let them answer for this test.
      for (const each of windows) each.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(x + width / 2, y + height / 2);
      for (const each of windows) each.style.pointerEvents = '';
      return !!top?.closest('.canvas-frame-title');
    });
  assert.ok(await nameInFront());
  await page.reload();
  await page.locator('.canvas-window').first().waitFor();
  await settle();
  assert.ok(await nameInFront());
  await page.click('#canvas-fit');
  await settle();
  ok('The name of a project stays in front of a window that was moved, also after a reload.');

  // Right-click: the corner of the new window is the clicked point.
  const corner = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x, y: box.y };
  };
  const menu = page.locator('.canvas-menu');
  let frozen = await doc();
  const inFrame = await page.evaluate(() => {
    const frame = document.querySelector('.canvas-frame').getBoundingClientRect();
    const view = document.querySelector('#canvas').getBoundingClientRect();
    for (let x = frame.right - 30; x > frame.left; x -= 25)
      for (let y = frame.bottom - 30; y > frame.top + 60; y -= 25) {
        const hit = document.elementFromPoint(x, y);
        if (x < view.right - 40 && hit?.className === 'canvas-frame')
          return { x, y, cwd: hit.canvasGroup.cwd };
      }
  });
  await page.mouse.click(inFrame.x, inFrame.y, { button: 'right' });
  await menu.waitFor();
  assert.deepEqual((await menu.locator('button').allInnerTexts()).slice(0, 2), [
    'Nouvelle conversation',
    'Choisir une conversation',
  ]);
  await page.screenshot({ path: join(captures, 'menu.png') });
  await menu.locator('button').first().click();
  await settle();
  let now = await doc();
  const added = now.items.find((item) => item.nonce);
  assert.equal(added.cwd, inFrame.cwd);
  let spotted = await corner(page.locator('.canvas-window.is-active'));
  assert.ok(
    Math.hypot(spotted.x - inFrame.x, spotted.y - inFrame.y) < 2,
    JSON.stringify({ spotted, inFrame }),
  );
  for (const item of frozen.items)
    assert.deepEqual(
      now.items.find((entry) => entry.id === item.id),
      item,
    );
  ok(
    'Right-click in a project frame: a new conversation there, its corner at the click, nothing else moved.',
  );

  for (const zoomOut of [0, 700]) {
    if (zoomOut) {
      await page.mouse.move(under.x, under.y);
      await page.mouse.wheel(0, 240);
      await page.mouse.wheel(0, 240);
      await settle();
    }
    const empty = await page.evaluate(() => {
      const view = document.querySelector('#canvas').getBoundingClientRect();
      for (let y = view.bottom - 120; y > view.top + 90; y -= 30)
        for (let x = view.left + 30; x < view.right - 60; x += 30)
          if (document.elementFromPoint(x, y)?.id === 'canvas') return { x, y };
    });
    await page.mouse.click(empty.x, empty.y, { button: 'right' });
    await menu.waitFor();
    assert.match(await menu.locator('button').first().innerText(), /^Nouvelle conversation · /);
    if (zoomOut) {
      await menu.locator('button', { hasText: 'Dans un autre projet' }).hover();
      await menu.nth(1).locator('button', { hasText: 'Domotique' }).click();
    } else {
      // An existing conversation, already placed: it moves to the click.
      frozen = await doc();
      await menu.locator('button', { hasText: 'Choisir une conversation' }).click();
      const picker = page.locator('#conversation-picker[open]');
      await picker.locator('button', { hasText: 'Boutique en ligne' }).click();
      await picker.locator('button', { hasText: 'Corriger une erreur dans le panier (suite)' }).click();
    }
    await settle();
    spotted = await corner(page.locator('.canvas-window.is-active'));
    assert.ok(Math.hypot(spotted.x - empty.x, spotted.y - empty.y) < 2, JSON.stringify({ spotted, empty }));
    now = await doc();
    if (zoomOut) assert.ok(now.projects.some((project) => project.cwd.endsWith('Domotique')));
    else assert.equal(now.items.length, frozen.items.length);
  }
  ok(
    'Right-click beside the projects: active project, another one, or an existing conversation, at any zoom.',
  );
  await page.locator('#canvas').focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  assert.equal(await menu.count(), 2);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await menu.count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await menu.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'canvas');
  ok('The menu works from the keyboard and closes with Escape.');
  for (const item of (await doc()).items.filter((entry) => entry.nonce))
    await page.locator(`[data-item="${item.id}"] .canvas-window-action`).last().dispatchEvent('click');
  await page.click('#canvas-fit');
  await settle();

  let from = await doc();
  const title = page.locator('.canvas-frame-title', { hasText: 'Boutique en ligne' });
  const handle = await title.boundingBox();
  const z = await zoom();
  await page.mouse.move(handle.x + 30, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 110, handle.y + handle.height / 2 + 50, { steps: 5 });
  await page.mouse.up();
  await settle();
  let to = await doc();
  for (const id of ['demo-1-10', 'demo-1-7', 'demo-1-8']) {
    const [a, b] = [place(from, id), place(to, id)];
    assert.ok(Math.hypot(b.x - a.x - 80 / z, b.y - a.y - 50 / z) < 3);
  }
  assert.deepEqual(place(from, 'demo-2-5'), place(to, 'demo-2-5'));
  ok('Moving the title of a project moves its windows together, and only them.');

  await page.click('#canvas-fit');
  await settle();
  const wide = await zoom();
  const target = card('Préparer les tests pour le panier (suite)');
  const spot = await target.boundingBox();
  await page.mouse.dblclick(spot.x + spot.width / 2, spot.y + spot.height - 12);
  await settle();
  assert.equal(await zoom(), 1);
  assert.ok((await centered(target)) < 3);
  await page.screenshot({ path: join(captures, 'close.png') });
  await page.click('#canvas-back');
  await settle();
  assert.ok(Math.abs((await zoom()) - wide) < 0.001);
  await page.screenshot({ path: join(captures, 'overview.png') });
  ok('A double-click centres the window at 100 %, and the previous view comes back.');

  await page.click('#new-session');
  await settle();
  saved = await doc();
  assert.equal(saved.items.filter((item) => item.nonce).length, 1);
  ok('A new conversation is placed on the canvas.');

  await pick('demo-1-8');
  await settle();
  saved = await doc();
  await page.reload();
  await page.locator('.canvas-window').first().waitFor();
  await settle();
  to = await doc();
  assert.deepEqual(to.items, saved.items);
  assert.deepEqual(to.projects, saved.projects);
  assert.ok(Math.abs(to.camera.cx - saved.camera.cx) < 2 && to.camera.z === saved.camera.z);
  assert.equal(await page.locator('.canvas-window.is-active').count(), 1);
  ok('After a reload, the canvas, its framing and the active conversation are back.');

  await toggle.click();
  await settle();
  const layoutAfter = await tabs();
  assert.deepEqual(
    layoutAfter.filter((id) => layoutBefore.includes(id)),
    layoutBefore,
  );
  assert.equal(layoutAfter.length, layoutBefore.length + 1, 'only the active conversation joins the tabs');
  assert.match(await page.locator('.dock-tab.is-focused').innerText(), /Préparer les tests pour le panier/);
  await toggle.click();
  await settle();
  assert.deepEqual((await doc()).items, saved.items);
  ok('Back in Windows mode: same tabs plus the active conversation; the canvas is unchanged.');

  // Change of mode: the conversation shown on both sides flies, input wins over it.
  const flying = async (stop) => {
    await page.evaluate(() => {
      const start = Document.prototype.startViewTransition;
      window.__flight = new Promise((done) => {
        document.startViewTransition = (update) => {
          delete document.startViewTransition;
          const flight = start.call(document, update);
          flight.ready.then(
            () => {
              const moves = document
                .getAnimations()
                .filter((move) => move.effect.pseudoElement?.startsWith('::view-transition'));
              const names = moves.map((move) => move.effect.pseudoElement);
              const begin = performance.now();
              flight.finished.then(() => done({ names, ms: performance.now() - begin }));
            },
            () => done({ names: [], ms: 0 }),
          ); // Skipped before its first frame.
          return flight;
        };
      });
    });
    await toggle.click();
    if (stop) await page.keyboard.press('Shift');
    return page.evaluate(() => window.__flight);
  };
  for (const inside of [false, true]) {
    const flight = await flying(false);
    assert.ok(
      flight.names.includes('::view-transition-group(conversation-demo-1-8)'),
      JSON.stringify(flight),
    );
    assert.ok(flight.ms > 150 && flight.ms < 450, `${flight.ms} ms`);
    assert.equal(await page.locator('#canvas:not(.is-away)').count(), inside ? 1 : 0);
  }
  await toggle.click();
  await toggle.click();
  await settle();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 1, 'two quick clicks come back');
  assert.ok((await flying(true)).ms < 150, 'a key ends it at once');
  await settle();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toggle.click();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 1);
  assert.equal(
    await page.evaluate(
      () =>
        document.getAnimations().filter((move) => move.effect.pseudoElement?.startsWith('::view-transition'))
          .length,
    ),
    0,
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await settle();
  assert.deepEqual((await doc()).items, saved.items);
  ok('The change of mode flies in 250 ms, gives way to any input, and is instant with reduced motion.');

  const closing = page.locator('.canvas-window.is-active');
  await closing.hover();
  await closing.locator('.canvas-window-action').last().click();
  await settle();
  assert.equal((await doc()).items.length, saved.items.length - 1);
  ok('Removing a window keeps the conversation in the sidebar.');
  await shown('demo-1-8');
  assert.equal(await row('demo-1-8').count(), 1);

  await fetch(`${sandbox.url}/api/sessions`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1-7', archived: true }),
  });
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('prime-studio.canvas'));
    saved.items.push({ ...saved.items[0], id: 'ghost', sessionId: 'supprimee', x: 5000 });
    window.__patched = JSON.stringify(saved);
  });
  const patched = await page.evaluate(() => window.__patched);
  await page.goto('about:blank');
  await context.addInitScript((value) => {
    if (sessionStorage.getItem('patched')) return;
    sessionStorage.setItem('patched', '1');
    localStorage.setItem('prime-studio.canvas', value);
  }, patched);
  await load();
  await settle();
  assert.equal(await page.locator('.canvas-window', { hasText: 'Conversation introuvable' }).count(), 1);
  assert.equal(await page.locator('.canvas-window', { hasText: 'Archivée' }).count(), 1);
  ok('An archived or deleted conversation keeps a card that says so; the layout holds.');

  // Sixteen tabs already: the active conversation of the canvas is refused, as usual.
  await toggle.click();
  await settle();
  for (let index = 0; index < 14 && (await page.locator('.dock-tab.is-conversation').count()) < 16; index++)
    await pick(`demo-0-${index}`);
  await settle();
  assert.equal(await page.locator('.dock-tab.is-conversation').count(), 16);
  const full = await tabs();
  await toggle.click();
  await settle();
  await pick('demo-3-0');
  await settle();
  await toggle.click();
  await page.locator('.toast.error').first().waitFor();
  await settle();
  assert.deepEqual(await tabs(), full);
  assert.equal(await page.locator('.dock-tab.is-focused').count(), 1);
  await toggle.click();
  await settle();
  assert.ok((await doc()).items.some((item) => item.sessionId === 'demo-3-0'));
  ok('With sixteen tabs open, the usual refusal applies and both layouts are kept.');

  // A narrow window: the tabs have no room there, the canvas does.
  await page.setViewportSize({ width: 1000, height: 900 });
  await settle();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 1);
  await toggle.click();
  await settle();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 0);
  assert.ok(await page.locator('#composer').isVisible());
  await toggle.click();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await settle();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 1);
  ok('Below 1081 px, the canvas stays, and its button leads to the classic view and back.');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
