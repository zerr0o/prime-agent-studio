// Regression: on mobile the "Derniers messages" pill must stay above the composer
// frame while typing (textarea autoresize) and when the viewport shrinks
// (keyboard / resize). Real app + browser, synthetic streaming transport.
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createScrollStudio } from './fixtures/native-scroll.mjs';

const { fixture, stream } = await createScrollStudio('studio-scroll-composer-');
const browser = await launchStudioBrowser({ channel: 'chrome' });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((cwd) => {
    localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, projectOverview: false }));
  }, fixture.cwd);
  await page.goto(fixture.url);
  await expect(page.locator('#allow-questions')).toBeEnabled({ timeout: 30000 });
  await page.locator('#allow-questions').check();
  await page.locator('#composer').fill('Tester le défilement.');
  await page.locator('#send-button').click();
  await expect(page.locator('#messages')).toContainText('Paragraphe 59', { timeout: 30000 });
  stream.finish();
  await expect(page.locator('#stop-button')).toBeHidden({ timeout: 30000 });

  const scroll = page.locator('#conversation-scroll');
  const bottom = page.locator('#scroll-bottom');
  // Detach by scrolling up so the pill becomes visible.
  await scroll.evaluate((s) => {
    s.scrollTop = s.scrollHeight - s.clientHeight - 400;
  });
  await expect(bottom).toBeVisible();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  async function geometry(label) {
    const g = await page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height };
      };
      const area = document.querySelector('.conversation-column .composer-area');
      const form = document.getElementById('composer-form');
      const input = document.getElementById('composer');
      const pill = document.getElementById('scroll-bottom');
      const offset = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--scroll-bottom-offset'),
      );
      return {
        area: rect(area),
        form: rect(form),
        input: rect(input),
        pill: rect(pill),
        areaHeight: area.offsetHeight,
        offset,
        pillHidden: pill.hidden,
      };
    });
    console.log(
      `${label}: pill.bottom=${g.pill.bottom.toFixed(1)} form.top=${g.form.top.toFixed(1)} area.h=${g.areaHeight} offset=${g.offset}`,
    );
    return g;
  }
  async function expectAboveComposer(label) {
    await expect
      .poll(
        async () => {
          const g = await geometry(label);
          return g.pill.bottom <= g.form.top - 8
            ? 'ok'
            : `pill.bottom=${g.pill.bottom} form.top=${g.form.top}`;
        },
        { timeout: 5000 },
      )
      .toBe('ok');
    const g = await geometry(`${label} (final)`);
    // The dynamic offset must track the composer height (+12px gap).
    expect(
      Math.abs(g.offset - (g.areaHeight + 12)) < 2,
      `${label}: --scroll-bottom-offset (${g.offset}) should equal composer height (${g.areaHeight}) + 12`,
    ).toBe(true);
  }

  await expectAboveComposer('baseline detached');
  // Typing the first words grows the textarea (autoresize): the pill must move up.
  const areaBefore = (await geometry('before typing')).areaHeight;
  await page
    .locator('#composer')
    .fill('Bonjour voici les premiers mots qui font grandir le champ sur mobile');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const areaAfter = (await geometry('after first words')).areaHeight;
  expect(areaAfter >= areaBefore, 'typing should grow or keep the composer height').toBe(true);
  await expectAboveComposer('first words typed');
  // Longer draft close to the mobile max-height: still no overlap.
  await page.locator('#composer').fill('Un brouillon plus long pour mobile.\n'.repeat(8));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(bottom).toBeVisible();
  await expectAboveComposer('long draft');
  // Keyboard/resize: shrink the visible height, the pill must stay above the frame.
  await page.setViewportSize({ width: 390, height: 600 });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(bottom).toBeVisible();
  await expectAboveComposer('keyboard height (600px)');
  await page.locator('#composer').fill('Encore quelques mots avec le clavier ouvert sur mobile');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expectAboveComposer('keyboard + typing');
  expect(errors).toEqual([]);
  console.log('Scroll-bottom composer PASS: pill stays above composer while typing and on keyboard resize');
} finally {
  try {
    stream.finish();
  } catch {}
  await browser.close();
  await fixture.close();
}
