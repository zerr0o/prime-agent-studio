// A run too long for the memory of the server: opened on the way, then after a cut, its
// conversation shows everything in order, and each new message where it was sent.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { createApp } from '../server.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-long-run-'));
const [cwd, agentHome, dataDir] = ['project', 'agent', 'studio'].map((name) => join(root, name));
const sessionDir = join(agentHome, 'sessions');
for (const path of [cwd, sessionDir, dataDir]) await mkdir(path, { recursive: true });
const sessionId = 'long-run';
const file = join(sessionDir, `${sessionId}.jsonl`);
let parentId = null;
let clock = 0;
/** Saves a message, as the engine does before it announces it. */
async function save(message, at) {
  const id = randomUUID();
  clock = Math.max(clock + 1, Date.now());
  const saved = { ...message, timestamp: at || clock };
  await appendFile(file, `${JSON.stringify({ type: 'message', id, parentId, timestamp: new Date(clock).toISOString(), message: saved })}\n`);
  parentId = id;
  return saved;
}
await writeFile(file, `${JSON.stringify({ type: 'session', id: sessionId, cwd, version: 3, timestamp: new Date().toISOString() })}\n`);
await save({ role: 'user', content: 'An older request' });
await save({ role: 'assistant', provider: 'test', model: 'demo', stopReason: 'stop', content: [{ type: 'text', text: 'An older answer' }] });

let agent;
const app = createApp({
  initialCwd: cwd,
  agentHome,
  sessionDir,
  dataDir,
  runtime: {
    getStatus: async () => ({ available: true, version: 'simulation' }),
    getModels: async () => ({ models: [{ id: 'test/demo', provider: 'test', name: 'Demo' }], default: { model: 'test/demo', thinking: '' } }),
    async start({ message, onEvent }) {
      const said = async (role, text, more = {}) => {
        const { timestamp } = await save({ role, content: [{ type: 'text', text }, ...(more.content || [])], ...more.saved }, more.at);
        onEvent({ kind: 'message_start', role });
        onEvent({ kind: 'message', message: { role, text, timestamp, tools: [], ...more.event } });
      };
      agent = {
        /** `at`: a message that waited its turn keeps the time it was written at. */
        user: (text, at) => said('user', text, { at }),
        /** One step: a sentence, and a tool whose output is large and comes in several times. */
        async step(name, size = 1_500_000) {
          const id = `call-${name}`;
          await said('assistant', `Step ${name}`, {
            content: [{ type: 'toolCall', id, name: 'demo', arguments: {} }],
            saved: { provider: 'test', model: 'demo', stopReason: 'toolUse' },
            event: { tools: [{ id, name: 'demo', args: {}, status: 'pending' }], stopReason: 'toolUse' },
          });
          onEvent({ kind: 'tool_start', id, name: 'demo', args: {} });
          const result = 'x'.repeat(size);
          for (const part of [0.3, 0.6, 0.9]) onEvent({ kind: 'tool_update', id, name: 'demo', result: result.slice(0, size * part) });
          onEvent({ kind: 'tool_end', id, name: 'demo', result, isError: false });
          await said('toolResult', result.slice(0, 200), { saved: { toolCallId: id, toolName: 'demo' }, event: { toolCallId: id, toolName: 'demo' } });
        },
        write: (text) => {
          onEvent({ kind: 'message_start', role: 'assistant' });
          onEvent({ kind: 'text', delta: text });
        },
        wrote: async (text) => {
          const { timestamp } = await save({ role: 'assistant', provider: 'test', model: 'demo', stopReason: 'stop', content: [{ type: 'text', text }] });
          onEvent({ kind: 'message', message: { role: 'assistant', text, timestamp, tools: [], stopReason: 'stop' } });
        },
      };
      onEvent({ kind: 'session', sessionId, cwd });
      await agent.user(message);
      const done = new Promise((finish) => {
        agent.end = () => {
          onEvent({ kind: 'done', sessionId, status: 'completed', code: 0 });
          finish({ status: 'completed', code: 0 });
        };
      });
      return { done, cancel: async () => agent.end() };
    },
    close: async () => {},
  },
});
await new Promise((ready) => app.server.listen(0, '127.0.0.1', ready));
const url = `http://127.0.0.1:${app.server.address().port}`;
const browser = await launchStudioBrowser();
const errors = [];
const ok = (message) => console.log(`ok - ${message}`);
try {
  const started = await fetch(`${url}/api/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, cwd, message: 'The first request' }),
  });
  assert.equal(started.status, 201, await started.clone().text());
  const steps = [];
  const work = async (count) => {
    for (let n = 0; n < count; n++) {
      steps.push(`Step ${steps.length + 1}`);
      await agent.step(steps.length);
    }
  };
  await work(4);
  await agent.user('A second request');
  await work(12);

  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: 'fr-FR' });
  await context.addInitScript(
    (selection) => localStorage.setItem('prime-studio.selection', JSON.stringify(selection)),
    { projectCwd: cwd, sessionId },
  );
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.goto(url);
  await page.locator(`.session-row[data-session-id="${sessionId}"] .session-select`).first().click();
  const scroller = page.locator('#conversation-scroll');
  /** What the conversation says from top to bottom, read by scrolling: it loads and draws as one goes. */
  const said = async (page) => {
    const scroller = page.locator('#conversation-scroll');
    const lines = [];
    const read = async () => {
      const seen = (await page.locator('#messages').innerText())
        .split('\n')
        .filter((line) => /^(An older|The first|A second|A new|Step|Being)/.test(line));
      assert.equal(new Set(seen).size, seen.length, `twice: ${seen}`);
      for (const line of seen) if (!lines.includes(line)) lines.push(line);
      return seen;
    };
    for (let turn = 0; turn < 20 && !(await read()).includes('An older request'); turn++) {
      await scroller.evaluate((node) => (node.scrollTop = 0));
      await page.waitForTimeout(250);
    }
    lines.length = 0;
    for (let end = false; !end; await page.waitForTimeout(120)) {
      await read();
      end = await scroller.evaluate((node) => {
        const before = node.scrollTop;
        node.scrollTop += 500;
        return node.scrollTop === before;
      });
    }
    return lines;
  };
  const lines = ['An older request', 'An older answer', 'The first request', ...steps.slice(0, 4), 'A second request', ...steps.slice(4)];
  const shows = (more = [], on = page) => expect.poll(() => said(on), { timeout: 40000 }).toEqual([...lines, ...more]);
  await shows();
  ok('Opened late, a long run shows its beginning, read from the saved conversation, then what follows.');

  await agent.user('A new request');
  lines.push('A new request');
  await shows();
  ok('A message sent meanwhile appears at the end, and the first request stays as it was.');

  // Cut from the server while it works a lot, in the middle of a sentence.
  await context.setOffline(true);
  await page.waitForTimeout(500);
  for (let n = 0; n < 13; n++) {
    lines.push(`Step after ${n}`);
    await agent.step(`after ${n}`);
  }
  agent.write('Being wri');
  await context.setOffline(false);
  await shows(['Being wri']);
  await agent.wrote('Being written, now whole');
  await agent.user('A new request after the cut');
  lines.push('Being written, now whole', 'A new request after the cut');
  await shows();
  ok('Back after a cut, nothing is missing and nothing is there twice.');

  // Who reads further up keeps the place, whatever was missed.
  await scroller.hover();
  await page.mouse.wheel(0, -2500);
  await page.waitForTimeout(500);
  const place = () =>
    page.locator('#messages').evaluate((root) => {
      const { top } = root.closest('.conversation-scroll').getBoundingClientRect();
      const row = [...root.querySelectorAll('.message')].find((node) => node.getBoundingClientRect().bottom > top + 40);
      return [row.innerText.match(/Step[^\n]*/)?.[0], Math.round(row.getBoundingClientRect().top - top)];
    });
  const reading = await place();
  assert.ok(reading[0]);
  await context.setOffline(true);
  app.server.closeAllConnections();
  for (let n = 0; n < 3; n++) {
    lines.push(`Step unseen ${n}`);
    await agent.step(`unseen ${n}`);
  }
  const whole = page.waitForResponse((response) => /replay=whole/.test(response.url()), { timeout: 30000 });
  await context.setOffline(false);
  await whole;
  await page.waitForTimeout(1500);
  assert.deepEqual(await place(), reading);
  await shows();
  ok('Back while reading further up, the place does not move, and what was missed is below.');

  // A message that waited its turn is older than the answers saved above it: they stay, for who comes
  // back and for who opens. If the conversation cannot be read then, it is asked for again.
  const written = Date.now();
  await scroller.evaluate((node) => (node.scrollTop -= 300));
  await scroller.hover();
  await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(500);
  await context.setOffline(true);
  app.server.closeAllConnections();
  for (let n = 0; n < 3; n++) {
    lines.push(`Step meanwhile ${n}`);
    await agent.step(`meanwhile ${n}`);
  }
  await agent.user('A new request that waited', written);
  lines.push('A new request that waited');
  agent.write('Being answered');
  let asked = 0;
  await page.route('**/api/history?*', (route) => (asked++ ? route.continue() : route.abort()));
  await context.setOffline(false);
  await expect.poll(() => asked, { timeout: 30000 }).toBeGreaterThan(1);
  await shows(['Being answered']);
  ok('A message that waited its turn hides nothing, even when the conversation is first out of reach.');

  // On a phone, the end comes first: neither the beginning, nor what is in between, for one frame.
  const pocket = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
  await pocket.addInitScript((selection) => {
    localStorage.setItem('prime-studio.selection', JSON.stringify(selection));
    const seen = (window.seen = []);
    requestAnimationFrame(function look() {
      const node = document.querySelector('#conversation-scroll');
      const box = node?.getBoundingClientRect();
      const rows = [...(node?.querySelectorAll('.message') || [])].filter((row) => {
        const { top, bottom, height } = row.getBoundingClientRect();
        return height && top < box.bottom && bottom > box.top;
      });
      const shown = rows.length
        ? rows.at(-1).innerText.match(/(?:An older|The first|A second|A new|Step|Being)[^\n]*/g)?.at(-1)
        : document.querySelector('#conversation-loading')?.checkVisibility() ? 'loading' : document.querySelector('#welcome')?.checkVisibility() ? 'welcome' : 'nothing';
      if (node && seen.at(-1) !== shown) seen.push(shown);
      requestAnimationFrame(look);
    });
  }, { cwd, sessionId, projectOverview: false });
  const phone = await pocket.newPage();
  phone.on('pageerror', (error) => errors.push(String(error.stack || error)));
  const network = await pocket.newCDPSession(phone);
  await network.send('Network.enable');
  await network.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 2.5e6, uploadThroughput: 1e6 });
  for (const open of [() => phone.goto(url), () => phone.reload()]) {
    await open();
    await expect.poll(() => phone.evaluate(() => window.seen.at(-1)), { timeout: 40000 }).toBe('Being answered');
    await phone.waitForTimeout(800);
    // The end as it is saved, then the answer that is being written.
    const seen = await phone.evaluate(() => window.seen);
    assert.deepEqual(seen.filter((line) => line !== 'A new request that waited'), ['loading', 'Being answered'], String(seen));
  }
  await shows(['Being answered'], phone);
  await pocket.close();
  ok('Opened again on a phone, it shows the end at once.');

  await agent.wrote('Being answered, now whole');
  lines.push('Being answered, now whole');
  await shows();
  agent.end();
  await expect(page.locator('#stop-button')).toBeHidden();
  await shows();
  assert.deepEqual(errors, []);
  ok('The end of the run changes nothing to it.');
} finally {
  await browser.close();
  agent?.end?.();
  await app.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
