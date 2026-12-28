// Media panel (dock kind `media`): the linked files of the FOCUSED conversation,
// a lock that pins one conversation while the focus moves, and tiles that open
// the shared viewer (image/video) or the document viewer (.md).
// Isolated fixture only: temp project, two synthetic conversations, real local
// files written on disk and an inert runtime. Never reads user sessions.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { PNG_BASE64 } from './fixtures/pixel.mjs';

const out = process.argv[2] || 'test-results';
const SESSION_A = 'media-conversation-a';
const SESSION_B = 'media-conversation-b';
const TITLE_A = 'Rendu de la calibration';
const TITLE_B = 'Export des filtres';
// Real WebM container header (EBML + DocType "webm" + Segment). The test checks
// the tile and the stream request, never a decoded frame.
const WEBM =
  '1a45dfa39f4286810142f7810142f2810442f381084282847765626d42878102428581021853806701ffffffffffffff';

const fixture = await createIsolatedApp({
  prefix: 'prime-agent-media-',
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture', nodeVersion: process.versions.node }),
    getModels: async () => ({ models: [], default: {} }),
    start: async () => {
      throw new Error('inert fixture');
    },
    close: async () => {},
  },
  appOptions: { openDirectory: async () => {} },
  seed: async ({ cwd, sessionDir }) => {
    await mkdir(join(cwd, 'media'), { recursive: true });
    await mkdir(join(cwd, 'docs'), { recursive: true });
    // Real local files: image, video and document, inside the project.
    await writeFile(join(cwd, 'media', 'capture.png'), Buffer.from(PNG_BASE64, 'base64'));
    await writeFile(join(cwd, 'media', 'spectre.png'), Buffer.from(PNG_BASE64, 'base64'));
    await writeFile(join(cwd, 'media', 'clip.webm'), Buffer.from(WEBM, 'hex'));
    await writeFile(
      join(cwd, 'docs', 'protocole.md'),
      '# Protocole de mesure\n\nMicrophone à 1 m, niveau de référence à 75 dB.\n',
    );
    await writeFile(join(cwd, 'docs', 'notes.md'), '# Notes\n\nGain maximal conservé par canal.\n');
    const at = (minute) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
    const transcript = (id, title, answer) => [
      { type: 'session', id, cwd, timestamp: at(0), version: 3 },
      { type: 'session_info', id: `${id}-name`, parentId: null, name: title, timestamp: at(0) },
      {
        type: 'message',
        id: `${id}-user`,
        parentId: `${id}-name`,
        timestamp: at(1),
        message: { role: 'user', content: id === SESSION_B
          ? [{type:'text', text:title}, {type:'image', mimeType:'image/png', data:PNG_BASE64}]
          : title },
      },
      ...(id === SESSION_A ? [
        { type: 'message', id: `${id}-call`, parentId: `${id}-user`, timestamp: at(2),
          message: { role: 'assistant', content: [
            { type: 'thinking', thinking: 'Comparer les courbes Orion.' },
            { type: 'toolCall', id: 'check', name: 'ipython', arguments: { code: 'print("Orion")' } },
          ], stopReason: 'toolUse' } },
        { type: 'message', id: `${id}-result`, parentId: `${id}-call`, timestamp: at(2),
          message: { role: 'toolResult', toolCallId: 'check', toolName: 'ipython',
            content: [{ type: 'text', text: 'Orion' }], isError: false } },
      ] : []),
      {
        type: 'message',
        id: `${id}-answer`,
        parentId: id === SESSION_A ? `${id}-result` : `${id}-user`,
        timestamp: at(2),
        message: { role: 'assistant', content: answer, stopReason: 'stop' },
      },
    ];
    // Markdown links for the three kinds. The image is linked twice (link plus
    // image syntax) so the panel must list it exactly once. The video keeps a
    // human label, so the caption shows the label and the badge falls back to
    // the kind.
    const answerA = [
      'Mesures terminées.',
      '',
      '- Capture : [capture.png](media/capture.png)',
      '- Missing example: [clip](media/absent.webm)',
      '- Vidéo : [clip de validation](media/clip.webm)',
      '- Document : [protocole.md](docs/protocole.md)',
      '',
      '![Capture du rendu](media/capture.png)',
    ].join('\n');
    const answerB = [
      'Export prêt.',
      '',
      '- Spectre : [spectre.png](media/spectre.png)',
      '- Document : [notes.md](docs/notes.md)',
    ].join('\n');
    await writeFile(
      join(sessionDir, `${SESSION_A}.jsonl`),
      transcript(SESSION_A, TITLE_A, answerA).map(JSON.stringify).join('\n') + '\n',
    );
    await writeFile(
      join(sessionDir, `${SESSION_B}.jsonl`),
      transcript(SESSION_B, TITLE_B, answerB).map(JSON.stringify).join('\n') + '\n',
    );
  },
});
await mkdir(out, { recursive: true });

const LAYOUT = {
  version: 4,
  enabled: true,
  root: {
    kind: 'split',
    id: 'main',
    dir: 'row',
    ratio: 0.58,
    first: {
      kind: 'group',
      id: 'conversation-group',
      panels: ['conversation', 'conv:second1'],
      active: 'conversation',
    },
    second: { kind: 'group', id: 'tools-group', panels: ['media', 'files', 'session'], active: 'media' },
  },
};
const sidecar = (cwd) => ({
  version: 1,
  activeId: 'conversation',
  entries: [
    {
      id: 'conversation',
      kind: 'session',
      sessionId: SESSION_A,
      projectCwd: cwd,
      execCwd: cwd,
      viewRunId: null,
      nonce: 'mediaprimary01',
      gen: null,
    },
    {
      id: 'conv:second1',
      kind: 'session',
      sessionId: SESSION_B,
      projectCwd: cwd,
      execCwd: cwd,
      viewRunId: null,
      nonce: 'mediasecondary01',
      gen: null,
    },
  ],
});

let browser;
const watchdog = setTimeout(() => {
  console.error('WATCHDOG media panel exceeded 150 s');
  void browser?.close();
  void fixture.close();
  process.exit(2);
}, 150000);
try {
  browser = await launchStudioBrowser();
  const context = await browser.newContext({
    locale: 'fr-FR',
    colorScheme: 'dark',
    hasTouch: true,
    viewport: { width: 1600, height: 1000 },
  });
  await context.addInitScript(
    ({ cwd, layout, views }) => {
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme: 'dark' }));
      localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, sessionId: null }));
      localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
      localStorage.setItem('prime-studio.docking.conversations', JSON.stringify(views));
    },
    { cwd: fixture.cwd, layout: LAYOUT, views: sidecar(fixture.cwd) },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const streamed = [];
  page.on('request', (request) => {
    const url = request.url();
    if (/\/api\/project-files\/(image|media)\?/.test(url)) streamed.push(url);
  });

  await page.goto(fixture.url);
  const panel = page.locator('.media-panel').first();
  await expect(panel).toBeVisible();
  const tile = (name) => panel.locator(`.media-tile[title*="${name}"]`);
  const names = () => panel.locator('.media-caption').allTextContents();

  // 1. The panel follows the focused conversation: conversation A.
  await expect(panel.locator('.media-title')).toHaveText(TITLE_A);
  await expect(tile('capture.png')).toHaveCount(1); // listed once, linked twice
  await expect(tile('clip.webm')).toHaveCount(1);
  await expect(tile('absent.webm')).toHaveCount(0);
  await expect(tile('protocole.md')).toHaveCount(0);
  await expect.poll(() => tile('capture.png').locator('.media-thumb').evaluate(t => t.querySelector('img')?.naturalWidth || 0)).toBeGreaterThan(0);
  const thumbBox = await tile('capture.png').locator('.media-thumb').boundingBox();
  assert.ok(Math.abs(thumbBox.width-thumbBox.height)<1);
  const input = page.locator('#composer');
  await input.fill('avant après');
  await input.evaluate(field => field.setSelectionRange(6,6));
  await tile('capture.png').click({button:'right'});
  await expect(page.locator('.media-context [role=menuitem]')).toHaveCount(3);
  await page.locator('.media-context [role=menuitem]').last().click();
  await expect(input).toHaveValue('avant `media/capture.png` après');
  await expect(input).toBeFocused();
  await expect(page.locator('#composer-form .composer-capsule')).toBeVisible();
  await expect(tile('spectre.png')).toHaveCount(0);
  await expect(tile('notes.md')).toHaveCount(0);
  // The count badge always matches the tiles on screen.
  await expect(panel.locator('.media-count')).toHaveText(
    String(await panel.locator('.media-tile').count()),
  );
  // Reference, label and kind per tile.
  await expect(tile('capture.png')).toHaveAttribute('title', 'media/capture.png');
  await expect(tile('capture.png').locator('.media-caption')).toHaveText('capture.png');
  await expect(tile('capture.png').locator('.media-thumb')).toHaveClass(/is-image/);
  await expect(tile('clip.webm').locator('.media-thumb')).toHaveClass(/is-video/);
  // The caption keeps the link label; the badge falls back to the kind when the
  // label is not a file name.
  await expect(tile('clip.webm').locator('.media-caption')).toHaveText('clip de validation');
  await expect(tile('clip.webm').locator('.media-format')).toHaveText('VIDEO');
  // Only visual media appear in the gallery.
  // Thumbnails come from the real local files through the project-files routes:
  // the reference route for the image, resolve + stream for the video.
  await expect
    .poll(() => streamed.some((url) => url.includes('image?') && url.includes('capture.png')))
    .toBe(true);
  await expect.poll(() => streamed.some((url) => url.includes('media?'))).toBe(true);
  await panel.screenshot({ path: join(out, 'media-panel-conversation-a.png') });
  // Reuse the same path for a different picture while the old thumbnail is cached.
  const replacement = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 30;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#00ff00'; ctx.fillRect(0,0,30,30);
    return canvas.toDataURL().split(',')[1];
  });
  await writeFile(join(fixture.cwd, 'media', 'capture.png'), Buffer.from(replacement, 'base64'));
  await page.locator('#composer').focus();
  await page.keyboard.press('Control+f');
  const localFind = page.locator('.conversation-find');
  await localFind.locator('input').fill('Export prêt');
  await expect(localFind.locator('output')).toHaveText('0/0');
  await localFind.locator('input').fill('Mesures terminées');
  await expect(localFind.locator('output')).toHaveText('1/1');
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('conversation-find'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(localFind).toHaveCount(0);
  await panel.locator('.media-search').focus();
  await page.keyboard.press('Control+f');
  await expect(localFind.locator('input')).toBeFocused();
  const field = localFind.locator('input');
  await expect(field).toBeVisible();
  await expect(field).toBeInViewport({ ratio: 0.95 });
  await field.click({ trial: true, timeout: 2000 });
  await page.keyboard.type('M');
  await expect(localFind.locator('output')).toHaveText(/^1\/\d+$/);
  await expect(field).toBeFocused({ timeout: 1000 });
  await page.keyboard.type('esures');
  await expect(field).toHaveValue('Mesures');
  await expect(localFind.locator('output')).toHaveText('1/1');
  await page.keyboard.press('Control+f');
  await expect(localFind).toHaveCount(1);
  const scopes = localFind.locator('button[aria-pressed]');
  const count = localFind.locator('output');
  const highlightedIn = selector => page.evaluate(selector => {
    const range = CSS.highlights.get('conversation-find')?.values().next().value;
    return range?.toString() === 'Orion' && !!range.startContainer.parentElement.closest(selector);
  }, selector);
  await field.fill('Orion');
  await expect(count).toHaveText('0/0');
  await scopes.first().click();
  await expect(count).toHaveText('1/1');
  await expect.poll(() => highlightedIn('.thinking-content')).toBe(true);
  await scopes.last().click();
  await expect(count).toHaveText('1/3');
  await expect(field).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('2/3');
  await expect.poll(() => highlightedIn('.tool-content pre:first-of-type')).toBe(true);
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('outline-style', 'none');
  const fieldBox = await field.boundingBox();
  expect((await count.boundingBox()).x - fieldBox.x - fieldBox.width).toBeGreaterThanOrEqual(8);
  await localFind.screenshot({path:`test-results/recherche-compteur-sans-lisere-v3-${Date.now()}.png`});
  await page.keyboard.press('Enter');
  await expect.poll(() => highlightedIn('.tool-content pre:last-of-type')).toBe(true);
  await scopes.first().click();
  await expect(count).toHaveText('1/2');
  await scopes.last().click();
  await expect(count).toHaveText('0/0');
  await expect(field).toBeFocused();
  await scopes.first().click();
  await scopes.last().click();
  await expect(count).toHaveText('1/3');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+f');
  await expect(localFind.locator('[aria-pressed="false"]:visible')).toHaveCount(2);
  await field.fill('Orion');
  await scopes.first().click();
  await scopes.last().click();
  await expect(count).toHaveText('1/3');
  const setReasoning = mode => page.locator(`input[name="reasoning-mode"][value="${mode}"]`)
    .first().evaluate(radio => radio.click());
  await setReasoning('hidden');
  await expect(localFind.locator('[aria-pressed]:visible')).toHaveCount(0);
  await expect(count).toHaveText('0/0');
  await field.fill('Mesures');
  await expect(count).toHaveText('1/1');
  await setReasoning('preview');
  await expect(localFind.locator('[aria-pressed="false"]:visible')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(panel.locator('.media-search')).toBeFocused();
  const search = panel.locator('.media-search');
  await search.fill('MÉDIA/CLIP');
  await expect(tile('capture.png')).toHaveCount(0);
  await expect(tile('clip.webm')).toHaveCount(1);
  await search.fill('introuvable-462');
  await expect(panel.locator('.media-status')).toContainText('Aucun résultat');
  await search.fill('');
  await expect(tile('capture.png')).toHaveCount(1);

  // 2. Switching conversation repaints the panel, with no stale tile.
  await page.locator('[data-dock-tab="conv:second1"]').click();
  await expect(panel.locator('.media-title')).toHaveText(TITLE_B);
  await expect(tile('spectre.png')).toHaveCount(1);
  await expect(tile('notes.md')).toHaveCount(0);
  const userImage = panel.locator('.media-tile').filter({ hasNotText: 'spectre.png' });
  await expect(userImage).toHaveCount(1);
  await expect.poll(() => userImage.evaluate(t => t.querySelector('img')?.naturalWidth || 0)).toBeGreaterThan(0);
  await userImage.click();
  await expect(page.locator('.media-viewer-download')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tile('capture.png')).toHaveCount(0);
  await expect(tile('clip.webm')).toHaveCount(0);
  await panel.screenshot({ path: join(out, 'media-panel-conversation-b.png') });

  // 3. The lock pins conversation B while the focus returns to A.
  const lock = page.locator('[data-dock-lock="media"]');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-dock-tab="media"]')).toHaveClass(/is-locked/);
  await page.locator('[data-dock-tab="conversation"]').click();
  await expect(page.locator('[data-dock-tab="conv:second1"]')).toHaveAttribute('aria-selected', 'false');
  // Give an unwanted refresh time to land, then prove the pin held.
  await page.waitForTimeout(600);
  await expect(panel.locator('.media-title')).toHaveText(TITLE_B);
  await expect(tile('spectre.png')).toHaveCount(1);
  await expect(tile('capture.png')).toHaveCount(0);
  await panel.screenshot({ path: join(out, 'media-panel-locked.png') });

  // 4. Unlocking rejoins the focused conversation.
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-dock-tab="media"]')).not.toHaveClass(/is-locked/);
  await expect(panel.locator('.media-title')).toHaveText(TITLE_A);
  await expect(tile('capture.png')).toHaveCount(1);
  assert.deepEqual(
    [...new Set(await names())].sort(),
    ['capture.png', 'clip de validation'],
    'the unlocked panel lists exactly the visuals linked by conversation A',
  );

  await expect.poll(() => tile('capture.png').evaluate(tile => {
    const img = tile.querySelector('img');
    if (!img?.naturalWidth) return 0;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return ctx.getImageData(0,0,1,1).data[1];
  })).toBeGreaterThan(220);
  // 5. An image tile opens the shared viewer on the visual gallery.
  await tile('capture.png').click();
  const viewer = page.locator('dialog.media-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.media-viewer-name')).toHaveText('capture.png');
  await viewer.screenshot({ path: join(out, 'media-panel-viewer.png') });
  await page.keyboard.press('ArrowRight'); // image + video only, never the document
  await expect(viewer.locator('.media-viewer-name')).toHaveText('clip de validation');
  await expect(viewer.locator('.media-viewer-name')).toHaveAttribute('title', 'media/clip.webm');
  await expect(viewer.locator('.media-viewer-count')).toHaveText('2 / 2');
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();

  // Before any zoom, the whole picture is there, whatever its shape.
  for (const [width, height] of [[900, 4000], [4000, 900]]) {
    const hidden = await page.evaluate(async ([width, height]) => {
      const { openMediaViewer } = await import('/public/media-viewer.js');
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const { element, close } = openMediaViewer([{ url: canvas.toDataURL(), name: 'shape.png', kind: 'image' }]);
      const image = element.querySelector('img');
      await image.decode();
      const [inner, outer] = [image, element.querySelector('.media-viewer-frame')].map((node) => node.getBoundingClientRect());
      close();
      return Math.max(outer.top - inner.top, inner.bottom - outer.bottom, outer.left - inner.left, inner.right - outer.right);
    }, [width, height]);
    assert.ok(hidden <= 0, `${width} x ${height}: ${hidden} px are cut off`);
  }

  // A slow history response must not block opening or decoding the selected photo.
  const historyGate = Promise.withResolvers();
  let historyRequested = false;
  const stallHistory = async route => {
    historyRequested = true;
    await historyGate.promise;
    return route.continue();
  };
  await page.route('**/api/history?*', stallHistory);
  try {
    await page.locator('#messages .inline-image-open').first().click({timeout:5000});
    await expect(viewer).toBeVisible();
    await expect.poll(() => historyRequested).toBe(true);
    await expect.poll(() => viewer.locator('img').first().evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  } finally {
    historyGate.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await expect(viewer.locator('.media-viewer-count')).toHaveText('1 / 2');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.locator('.media-viewer-name')).toHaveText('clip de validation');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer.locator('.media-viewer-name')).toHaveText('capture.png');
  await page.keyboard.press('Escape');

  // 6. Hidden then shown again, the panel keeps its tiles: nothing is loaded again.
  const first = await panel.locator('.media-tile').first().elementHandle();
  await page.locator('[data-dock-tab="files"]').click({ position: { x: 14, y: 14 } });
  await expect(panel).toBeHidden();
  await page.locator('[data-dock-tab="media"]').click({ position: { x: 14, y: 14 } });
  await expect(panel).toBeVisible();
  assert.ok(await first.evaluate((node) => node.isConnected));

  // 7. A document tile opens the document viewer instead.
  await panel.locator('[data-choice=files]').click();
  const docThumb = tile('protocole.md').locator('.media-thumb');
  await expect(docThumb).not.toHaveClass(/is-image|is-video/);
  await expect(tile('protocole.md').locator('.media-format')).toHaveText('MD');
  const closeB = page.locator('[data-dock-close="conv:second1"]');
  await closeB.tap();
  await expect(closeB).toHaveCount(0);
  const lockBox = await page.locator('[data-dock-lock="media"]').boundingBox();
  const closeBox = await page.locator('[data-dock-close="media"]').boundingBox();
  assert.ok(closeBox.x >= lockBox.x + lockBox.width && closeBox.width >= 40);
  await tile('protocole.md').click();
  const docViewer = page.locator('.inspector-viewer[open]');
  await expect(docViewer).toBeVisible();
  await expect(docViewer).toContainText('protocole.md');
  await expect(docViewer).toContainText('Protocole de mesure');

  assert.deepEqual(errors, []);
  await context.close();
  console.log(
    'Media panel passed: linked image/video/document tiles, follows the focused conversation, lock pins and unlock rejoins, viewer and document navigation, cropped screenshots in ' +
      out +
      '.',
  );
} finally {
  clearTimeout(watchdog);
  try {
    await browser?.close();
  } catch {}
  await fixture.close();
}
