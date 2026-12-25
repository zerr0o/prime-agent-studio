import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { Type } from 'typebox';
import { createStudioTools, signature } from '../lib/studio-tools.mjs';
import studioRoadmap from '../runtime/studio-roadmap-extension.mjs';

const echo = {
  name: 'echo',
  description: 'Repeat.',
  promptGuidelines: ['Echo rule.'],
  parameters: Type.Object(
    { text: Type.String(), mode: Type.Optional(Type.Union([Type.Literal('low'), Type.Literal('high')])) },
    { additionalProperties: false },
  ),
  execute: async (_id, params, _signal, _update, context) => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ...params,
          cwd: context.cwd,
          id: context.sessionManager.getSessionId(),
          shared: context.sessionManager.getStudioSharedMemories(),
        }),
      },
    ],
  }),
};
const main = { sessionId: 'main', sessionFile: 'main.jsonl', cwd: 'C:/projet' };
async function host(t, extension, sessions = { main }, options = {}) {
  const resolveSession = async (id) => sessions[id] || null;
  const tools = createStudioTools({ extensions: [extension], resolveSession, ...options });
  t.after(() => tools.close());
  const [port, token] = (await tools.endpoint()).split(':');
  const call = (tool, args, { session = 'main', authorization = `Bearer ${token}`, raw } = {}) => {
    const sent = request({ host: '127.0.0.1', port, method: 'POST', headers: { authorization } });
    const answer = new Promise((resolve, reject) => {
      sent.on('error', reject);
      sent.on('response', async (response) => {
        let text = '';
        for await (const chunk of response) text += chunk;
        resolve({ status: response.statusCode, ...JSON.parse(text) });
      });
    });
    sent.end(raw ?? JSON.stringify({ session, tool, arguments: args }));
    return Object.assign(answer, { abort: () => sent.destroy() });
  };
  return { tools, call };
}

test('signatures: optional names, choices, nested objects and a depth limit', () => {
  const registered = new Map();
  studioRoadmap({ registerTool: (tool) => registered.set(tool.name, tool), on() {} }, { socketPath: 'x', token: 'y' });
  assert.equal(
    signature(registered.get('roadmap_read')),
    'roadmap_read(target?: "overview" | "plan" | "backlog", planId?: str, offset?: int, limit?: int)',
  );
  const plan = signature(registered.get('roadmap_plan'));
  assert.match(plan, /^roadmap_plan\(action: "init" \| "create"/);
  assert.match(plan, /expectedRevision: int/);
  assert.match(plan, /milestone\?: str \| None/);
  assert.match(plan, /steps\?: \[\{id\?: str, text: str, note\?: str, done\?: bool, children\?: \[\{/);
  assert.match(plan, /\{…\}/);
});

test('calls: result, context, invalid arguments, unknown names and sessions', async (t) => {
  const { call } = await host(t, (pi) => pi.registerTool(echo));
  assert.deepEqual(await call('echo', { text: 'é' }), {
    status: 200,
    result: { text: 'é', cwd: 'C:/projet', id: 'main', shared: false },
  });
  assert.equal(
    (await call('echo', { page: 1 })).error,
    'Invalid arguments: arguments must have required properties text; page is unknown. Expected echo(text: str, mode?: "low" | "high")',
  );
  assert.match((await call('echo', { text: '', mode: 'x' })).error, /^Invalid arguments: mode has an unexpected value\. /);
  assert.match((await call('other', {})).error, /no function "other"/);
  assert.match((await call('echo', { text: '' }, { session: 'gone' })).error, /no conversation in progress/);
  assert.match((await call('', {}, { raw: '{' })).error, /JSON/);
  assert.match((await call('echo', { text: 'x'.repeat(300 * 1024) })).error, /too large/);
  assert.equal((await call('echo', { text: '' }, { authorization: 'Bearer nope' })).status, 403);
});

test('the agent sees the offered tools and their rules, only the rules of the internal ones', async (t) => {
  const { tools, call } = await host(t, (pi) => {
    pi.registerTool({ ...echo, offered: (session) => session.sessionId === 'main' });
    pi.registerTool({ ...echo, name: 'secret', internal: true, promptGuidelines: ['Inner rule.'] });
  });
  const text = (await call('help', {})).result;
  assert.match(text, /- `echo\(text: str, mode\?: "low" \| "high"\)`: Repeat\.\n\nEcho rule\.\nInner rule\.$/);
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(tools.describe({ sessionId: 'other' }), /echo|Echo/);
});

test('the rules follow the options of the conversation, also during a turn', async (t) => {
  let on = false;
  const rules = ({ sessionId }) => [`${sessionId}: ${on ? 'on' : 'off'}`];
  const { tools, call } = await host(t, (pi) => pi.registerTool(echo), { main }, { rules });
  assert.match(tools.describe({ sessionId: 'main' }), /\nmain: off$/);
  on = true;
  assert.match((await call('help', {})).result, /\nmain: on$/);
});

test('images come next to the result, for the agent to see', async (t) => {
  const image = { type: 'image', mimeType: 'image/png', data: 'aGk=' };
  const { call } = await host(t, (pi) =>
    pi.registerTool({ ...echo, execute: async () => ({ content: [{ type: 'text', text: '{"w":1}' }, image] }) }),
  );
  assert.deepEqual(await call('echo', { text: '' }), { status: 200, result: { w: 1 }, images: [image] });
});

test('activity: starts with the first call, ends when the session is idle, starts again', async (t) => {
  const log = [];
  const { tools, call } = await host(t, (pi) => {
    for (const event of ['agent_start', 'agent_end'])
      pi.on(event, (_event, context) => log.push(`${event} ${context.sessionManager.getSessionId()}`));
    pi.registerTool({ ...echo, execute: async () => (log.push('call'), { content: [{ type: 'text', text: 'plain text' }] }) });
  });
  assert.equal((await call('echo', { text: '' })).result, 'plain text');
  await call('echo', { text: '' });
  tools.end((session) => session.sessionId === 'other');
  tools.end((session) => session.sessionId === 'main');
  tools.end((session) => session.sessionId === 'main');
  await call('echo', { text: '' });
  assert.deepEqual(log, ['agent_start main', 'call', 'call', 'agent_end main', 'agent_start main', 'call']);
});

test('an interrupted Python cell cancels what it was waiting for', async (t) => {
  let started, cancelled;
  const running = new Promise((resolve) => (started = resolve));
  const stopped = new Promise((resolve) => (cancelled = resolve));
  const { call } = await host(t, (pi) =>
    pi.registerTool({
      ...echo,
      execute: (_id, _params, signal) =>
        new Promise(() => {
          signal.addEventListener('abort', cancelled);
          started();
        }),
    }),
  );
  const answer = call('echo', { text: '' });
  answer.catch(() => {});
  await running;
  answer.abort();
  await stopped;
});
