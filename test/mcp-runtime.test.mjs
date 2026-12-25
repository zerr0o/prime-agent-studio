import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { createMcpService } from '../lib/mcp-service.mjs';
import { mcpRevision } from '../lib/mcp-config.mjs';

function deferred() {
  let resolvePromise, reject;
  const promise = new Promise((done, fail) => {
    resolvePromise = done;
    reject = fail;
  });
  return { promise, resolve: resolvePromise, reject };
}

async function fixture(t) {
  const agentHome = '/fixture/agent-home';
  const calls = [];
  let config = { type: 'stdio', command: 'fixture-mcp', enabled: true };
  const service = (enginePython) => {
    const result = createMcpService({
      agentHome,
      environment: { PRIME_AGENT_INTERNAL_PARENT_ID: 'must-not-leak' },
      store: {
        async get(name) {
          assert.equal(name, 'Unity_MCP_Vtrott');
          return { config: structuredClone(config) };
        },
      },
      enginePython: enginePython || (() => assert.fail('Must not ask for the Python')),
      spawnProcess(command, args, options) {
        const child = Object.assign(new EventEmitter(), {
          exitCode: null,
          signalCode: null,
          stdout: new EventEmitter(),
          stdin: new EventEmitter(),
        });
        child.stdin.end = (source) => {
          calls.push({ command, args, options, payload: JSON.parse(source) });
          queueMicrotask(() => {
            child.stdout.emit('data', JSON.stringify({ tools: [{ name: 'get_scene' }], total: 1 }));
            child.exitCode = 0;
            child.emit('close', 0);
          });
        };
        return child;
      },
    });
    t.after(() => result.close());
    return result;
  };
  return {
    agentHome,
    calls,
    service,
    request: () => ({ name: 'Unity_MCP_Vtrott', revision: mcpRevision(config) }),
    change: (values) => {
      config = { ...config, ...values };
    },
  };
}

test('a test of an MCP server runs hidden, with the Python that the engine has at that moment', async (t) => {
  const f = await fixture(t);
  let generation = 0;
  const service = f.service(async ({ signal }) => {
    assert.ok(signal instanceof AbortSignal);
    return `python-${++generation}`;
  });
  const result = await service.probe(f.request());
  assert.equal(result.total, 1);
  assert.deepEqual(result.tools, [{ name: 'get_scene' }]);
  await service.probe(f.request());
  assert.deepEqual(
    f.calls.map((call) => call.payload.python),
    ['python-1', 'python-2'],
  );
  const [{ payload, options }] = f.calls;
  assert.equal(payload.agentHome, f.agentHome);
  assert.equal(options.env.PRIME_AGENT_CODING_AGENT_DIR, f.agentHome);
  assert.equal(options.env.PRIME_AGENT_INTERNAL_PARENT_ID, undefined);
  assert.equal(options.windowsHide, true);
  assert.equal(options.shell, false);
});

test('a disabled MCP server does not trigger runtime installation', async (t) => {
  const f = await fixture(t);
  f.change({ enabled: false });
  await assert.rejects(f.service().probe(f.request()), { status: 400 });
  assert.equal(f.calls.length, 0);
});

test('configuration changes during runtime preparation prevent a stale MCP connection', async (t) => {
  const f = await fixture(t),
    entered = deferred(),
    release = deferred();
  const service = f.service(async () => {
    entered.resolve();
    await release.promise;
    return 'python';
  });
  const probe = service.probe(f.request());
  const rejection = assert.rejects(probe, { status: 409 });
  await entered.promise;
  f.change({ command: 'different-mcp' });
  release.resolve();
  await rejection;
  assert.equal(f.calls.length, 0);
});

test('disabling a server while its runtime prepares prevents worker launch', async (t) => {
  const f = await fixture(t),
    entered = deferred(),
    release = deferred();
  const service = f.service(async () => {
    entered.resolve();
    await release.promise;
    return 'python';
  });
  const rejection = assert.rejects(service.probe(f.request()), { status: 409 });
  await entered.promise;
  f.change({ enabled: false });
  release.resolve();
  await rejection;
  assert.equal(f.calls.length, 0);
});

test('closing MCP management aborts pending runtime preparation and never spawns a worker', async (t) => {
  const f = await fixture(t),
    entered = deferred();
  let signal;
  const service = f.service((options) => {
    signal = options.signal;
    entered.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('preparation aborted')), { once: true });
    });
  });
  const rejection = assert.rejects(service.probe(f.request()), { status: 503 });
  await entered.promise;
  service.close();
  await rejection;
  assert.equal(signal.aborted, true);
  assert.equal(f.calls.length, 0);
  await assert.rejects(service.probe(f.request()), { status: 503 });
});

test('a failed automatic preparation releases its probe slot and can be retried successfully', async (t) => {
  const f = await fixture(t);
  let attempts = 0;
  const service = f.service(async () => {
    attempts++;
    if (attempts <= 2) throw new Error('temporary package download failure');
    return 'python';
  });
  await assert.rejects(service.probe(f.request()), { status: 503 });
  await assert.rejects(service.probe(f.request()), { status: 503 });
  assert.equal((await service.probe(f.request())).total, 1);
  assert.equal(attempts, 3);
  assert.equal(f.calls.length, 1);
});
