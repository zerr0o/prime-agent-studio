import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** The Python of the engine, once `npm run setup:runtime` installed it in this folder. */
export const enginePython =
  process.env.PRIME_AGENT_KERNEL_PYTHON ||
  resolve('.local/rust-kernel/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

export const delay = (ms) => new Promise((done) => setTimeout(done, ms));

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export const gitEnv = () => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GIT_EDITOR: 'true',
  GIT_CONFIG_NOSYSTEM: '1',
});

export async function git(cwd, args) {
  const { stdout } = await exec('git', args, {
    cwd,
    windowsHide: true,
    shell: false,
    timeout: 20000,
    maxBuffer: 4 * 1024 * 1024,
    env: gitEnv(),
  });
  return String(stdout);
}

export async function commitAll(cwd, message) {
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', message]);
  return (await git(cwd, ['rev-parse', 'HEAD'])).trim();
}

export function createInitRepo({ userName, userEmail }) {
  return async function initRepo(dir) {
    await mkdir(dir, { recursive: true });
    await git(dir, ['init', '-b', 'main']);
    await git(dir, ['config', 'user.name', userName]);
    await git(dir, ['config', 'user.email', userEmail]);
    await git(dir, ['config', 'commit.gpgsign', 'false']);
    await git(dir, ['config', 'core.autocrlf', 'false']);
    await writeFile(join(dir, 'app.txt'), 'v1\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-m', 'initial']);
    return (await git(dir, ['rev-parse', 'HEAD'])).trim();
  };
}

export function createTempDir(prefix) {
  return async function tempDir(t) {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    t.after(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    return dir;
  };
}

export function createTemporary(prefix) {
  return async function temporary(t) {
    const root = await mkdtemp(join(tmpdir(), prefix));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    return root;
  };
}

export function http(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('error', reject);
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

export async function fetchJson(base, path, body) {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, json, text };
}

export function fakeRuntime() {
  const controls = [];
  return {
    controls,
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return {
        models: [{ id: 'openai/gpt-5.6-luna', name: 'Luna', provider: 'openai' }],
        default: { model: 'openai/gpt-5.6-luna', thinking: 'medium' },
      };
    },
    async start(input) {
      let finishDone;
      const done = new Promise((resolveDone) => {
        finishDone = resolveDone;
      });
      const control = {
        input,
        cancelCalls: 0,
        done,
        finish(result = { status: 'completed', code: 0 }) {
          input.onEvent({ kind: 'done', ...result });
          finishDone(result);
        },
        async cancel() {
          control.cancelCalls++;
          control.finish({ status: 'stopped', code: 130 });
          return done;
        },
      };
      controls.push(control);
      return control;
    },
    async close() {
      await Promise.all(controls.map((control) => control.cancel()));
    },
  };
}

export function fakeThrowingRuntime() {
  return {
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return { models: [], default: {} };
    },
    async start() {
      throw new Error('no runs in this fixture');
    },
    async close() {},
  };
}

export function deferredGate() {
  let markEntered;
  let release;
  const entered = new Promise((resolve) => {
    markEntered = resolve;
  });
  const paused = new Promise((resolve) => {
    release = resolve;
  });
  return {
    pause() {
      markEntered();
      return paused;
    },
    async wait() {
      let timer;
      try {
        await Promise.race([
          entered,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Preflight did not reach the gate.')), 3000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    release,
  };
}

export function gateMethod(target, method) {
  const original = target[method];
  const gate = deferredGate();
  target[method] = async (...args) => {
    await gate.pause();
    return original.apply(target, args);
  };
  return {
    wait: gate.wait,
    release() {
      target[method] = original;
      gate.release();
    },
  };
}

const screenshotBytes = Buffer.from('fake-screenshot-bytes').toString('base64');

export function fakeBrowserPipe({ connected = true, failMethod, intercept } = {}) {
  let receive, bound;
  const calls = [];
  const event = (event, params, sessionId) => receive({ ...bound, event, params, sessionId });
  const disconnect = () => { connected = false; receive({ event: 'disconnected' }); };
  const connectNative = listener => {
    receive = listener;
    return {
      get connected() { return connected; }, close: disconnect, reset: disconnect, retry: async () => connected,
      async call(op, tab, epoch, payload = {}, signal) {
        const result = intercept?.({ op, tab, epoch, payload, signal, receive });
        if (result !== undefined) return result;
        calls.push({ op, tab, epoch, ...payload });
        if (op === 'open') {
          receive({tab, epoch, event:'titleChanged', params:{title:'Fixture'}});
          return { binding: tab, proxyPort: payload.proxyPort, projectKey: payload.projectKey };
        }
        if (op === 'activate') bound = { tab, epoch };
        if (op === 'capture') return { data: screenshotBytes };
        if (payload.method === failMethod && payload.sessionId) throw Error('guard unsupported');
        switch (payload.method) {
          case 'Page.getFrameTree': return { frameTree: { frame: { id: 'main' } } };
          case 'Page.getLayoutMetrics': return { cssVisualViewport: { clientWidth: 320, clientHeight: 240 } };
          case 'Page.navigate': event('Page.frameNavigated', { frame: { id: 'main', url: payload.params.url } }); break;
          case 'Accessibility.getFullAXTree': return { nodes: [{ nodeId: '1', backendDOMNodeId: 1, role: { value: 'button' }, name: { value: 'Submit' } }] };
          case 'DOMSnapshot.captureSnapshot': return { strings: [], documents: [{ nodes: { backendNodeId: [1], attributes: [[]], parentIndex: [-1] }, layout: { nodeIndex: [0], bounds: [[10, 20, 40, 30]] } }] };
          case 'DOM.getBoxModel': return { model: { border: [10, 20, 50, 20, 50, 50, 10, 50] } };
          case 'DOM.describeNode': return { node: { localName: 'button' } };
        }
        return {};
      },
    };
  };
  function offerMount(sid) {
    const ticket = randomBytes(32).toString('hex');
    receive({ tab: '', epoch: 0, event: 'mount', params: { sid, ticket } });
    return ticket;
  }
  return { connectNative, event, disconnect, reconnect: () => { connected = true; }, offerMount, calls };
}

export function fakeDriver(hooks = {}, image = screenshotBytes) {
  const calls = [];
  const driver = {
    calls,
    stopped: [],
    async request(command) {
      calls.push(command);
      if (hooks.onRequest) return hooks.onRequest(command, calls);
      if (command.method === 'status')
        return { supported: true, platform: 'win32', hotkey: 'Ctrl+Alt+Shift+F10' };
      if (command.method === 'windows') return { windows: [] };
      if (command.method === 'observe')
        return {
          image: { data: image, mimeType: 'image/png' },
          frame: {
            width: 800,
            height: 600,
            bounds: { x: 0, y: 0, width: 1600, height: 1200 },
            capturedAt: '2026-09-22T00:00:00.000Z',
          },
        };
      if (command.method === 'act') return { executed: command.params.actions.length };
      throw new Error(`unexpected ${command.method}`);
    },
    async stop(reason) {
      driver.stopped.push(reason || 'user');
    },
    async close() {},
  };
  return driver;
}

export function createFakeChild({ sessionId, runId, agentId = 'agent-child-1', childSession = 'child-1', model }) {
  return function fakeChild(overrides = {}) {
    const merged = { sessionId, runId, agentId, childSession, model, ...overrides };
    return {
      ownerId: merged.runId,
      rootSessionId: merged.sessionId,
      sessionId: merged.childSession,
      agentSessionId: merged.childSession,
      agentId: merged.agentId,
      cwd: '/tmp/p',
      name: 'CU helper',
      model: merged.model,
      imageCapable: true,
    };
  };
}

export function stubNative(authData = new Map(), catalog = []) {
  return async () => ({
    BUILTIN_MCP_CATALOG: catalog,
    FileSettingsStorage: class {
      constructor(first, second) {
        this.file = join(second || first, 'settings.json');
      }
      withLock(scope, fn) {
        const current = existsSync(this.file) ? readFileSync(this.file, 'utf8') : undefined;
        const next = fn(current);
        if (next !== undefined) writeFileSync(this.file, next, { mode: 0o600 });
      }
    },
    AuthStorage: {
      create: () => ({
        get: (key) => authData.get(key),
        set: (key, value) => authData.set(key, value),
        removeVerified: (key) => authData.delete(key),
      }),
    },
  });
}

// Binary-safe request helper: media responses are not text.
export function mediaHttp(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((done, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const body = Buffer.concat(chunks);
        let json;
        try {
          json = JSON.parse(body.toString('utf8'));
        } catch {
          /* binary body */
        }
        done({ status: response.statusCode, headers: response.headers, body, json });
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('fixture request timed out')));
    req.on('error', reject);
    req.end();
  });
}

export function mediaRuntime() {
  return {
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return { models: [], default: { model: 'fixture/no-provider' } };
    },
    async start() {
      throw new Error('no agents in fixture');
    },
    async close() {},
  };
}

export function createComputerApi(port) {
  return function api(path, { method = 'GET', body, headers = {} } = {}) {
    return new Promise((done, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            ...(payload !== undefined
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
            ...headers,
          },
        },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => (text += chunk));
          response.on('error', reject);
          response.on('end', () => {
            let json;
            try {
              json = JSON.parse(text);
            } catch {
              /* Non-JSON response. */
            }
            done({ status: response.statusCode, text, json });
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('Fixture HTTP request timed out.')));
      req.end(payload);
    });
  };
}

export const conversationEntry = (over = {}) => ({
  id: 'conversation',
  kind: 'new',
  sessionId: null,
  projectCwd: null,
  execCwd: null,
  viewRunId: null,
  nonce: 'n1',
  gen: null,
  ...over,
});

export const historyRuntime = () => ({
  async getStatus() {
    return { available: false, version: null };
  },
  async getModels() {
    return { models: [], default: null };
  },
  async close() {},
});

export function createHistoryRaw(port) {
  return function raw(path, { headers = {} } = {}) {
    return new Promise((done, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          done({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      });
      req.on('error', reject);
      req.end();
    });
  };
}

export const closeTabsLayout = () => ({
  version: 4,
  root: {
    kind: 'split',
    id: 'root',
    dir: 'row',
    ratio: 0.6,
    first: {
      kind: 'group',
      id: 'left',
      panels: ['conversation', 'conv:b', 'roadmap'],
      active: 'conversation',
    },
    second: { kind: 'group', id: 'right', panels: ['conv:c', 'session', 'files'], active: 'conv:c' },
  },
});

export function part(source, start, end) {
  const a = source.indexOf(start),
    b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `production function ${start}`);
  return source.slice(a, b);
}
