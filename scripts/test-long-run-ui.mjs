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
let clock = Date.now() - 3600000;
/** Saves a message, as the engine does before it announces it. */
async function save(message) {
  const id = randomUUID();
  clock += 1000;
  const saved = { ...message, timestamp: clock };
  await appendFile(file, `${JSON.stringify({ type: 'message', id, parentId, timestamp: new Date(clock).toISOString(), message: saved })}\n`);
  parentId = id;
  return saved;
}
await writeFile(file, `${JSON.stringify({ type: 'session', id: sessionId, cwd, version: 3, timestamp: new Date(clock).toISOString() })}\n`);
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
        const { timestamp } = await save({ role, content: [{ type: 'text', text }, ...(more.content || [])], ...more.saved });
        onEvent({ kind: 'message_start', role });
        onEvent({ kind: 'message', message: { role, text, timestamp, tools: [], ...more.event } });
      };
      agent = {
        user: (text) => said('user', text),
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
  const said = async () => {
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
  const shows = (more = []) => expect.poll(said, { timeout: 40000 }).toEqual([...lines, ...more]);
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
