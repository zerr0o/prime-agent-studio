import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createApp } from '../server.mjs';

// Backend regression test for the removed Gemini subscription (Antigravity
// ACP) engine. Synthetic temporary directories only: no real profile is read
// or modified. Old external transcripts stay readable, but any native run on
// retired gemini/... model ids (never native google/... ids) or resuming a
// session whose JSONL header names the retired provider is rejected with no
// fallback and no writes.

function fakeRuntime() {
  const controls = [];
  const runtime = {
    controls,
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return {
        models: [
          { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', provider: 'google' },
          { id: 'openai/gpt-5.6-luna', name: 'Luna', provider: 'openai' },
        ],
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
        done,
        emit(event) {
          input.onEvent(event);
        },
        finish(result = { status: 'completed', code: 0 }) {
          input.onEvent({ kind: 'done', ...result });
          finishDone(result);
        },
        async cancel() {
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
  return runtime;
}

async function fixture(t, extraOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'prime-studio-retired-'));
  const cwd = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  const dataDir = join(root, 'local');
  const agentHome = join(root, 'agent');
  await Promise.all([mkdir(cwd), mkdir(sessionDir), mkdir(agentHome)]);
  // Clearly external retired transcript: header names provider 'gemini' and
  // the stored model is the doubled external-only id. No native model entry.
  await writeFile(
    join(sessionDir, '2026-retired-external.jsonl'),
    [
      {
        type: 'session',
        version: 3,
        id: 'retired-external',
        timestamp: '2026-10-01T00:00:00.000Z',
        cwd,
        provider: 'gemini',
        engine: 'gemini-acp',
      },
      {
        type: 'message',
        id: 'external-message',
        parentId: null,
        message: { role: 'user', content: 'Old external conversation' },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n') + '\n',
  );
  const runtime = fakeRuntime();
  const app = createApp({ agentHome, sessionDir, dataDir, initialCwd: cwd, runtime, ...extraOptions });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const port = app.server.address().port;
  t.after(async () => {
    await app.close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  function api(path, { method = 'GET', body, headers = {} } = {}) {
    return new Promise((done, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const outgoing = {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(payload !== undefined ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      };
      const req = request({ hostname: '127.0.0.1', port, path, method, headers: outgoing }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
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
      });
      req.on('error', reject);
      req.end(payload);
    });
  }
  return { root, cwd, sessionDir, runtime, app, api };
}

test('retired gemini subscription ids are rejected with no fallback or writes', async (t) => {
  const f = await fixture(t);
  for (const model of ['gemini/auto', 'gemini/gemini-2.5-pro', 'gemini/gemini/auto', 'GEMINI/auto']) {
    const result = await f.api('/api/runs', {
      method: 'POST',
      body: { cwd: f.cwd, message: 'Hello', model },
    });
    assert.equal(result.status, 410, `${model}: ${result.text}`);
    assert.match(result.json?.error || '', /Retired provider/, `${model}: ${result.text}`);
  }
  assert.equal(f.runtime.controls.length, 0, 'rejected runs never reach the native runner');
});

test('old external gemini transcripts stay readable but never resume natively', async (t) => {
  const f = await fixture(t);
  const before = await readFile(join(f.sessionDir, '2026-retired-external.jsonl'), 'utf8');
  const history = await f.api('/api/history?id=retired-external');
  assert.equal(history.status, 200, history.text);
  assert.equal(history.json?.id, 'retired-external');
  // Resume with no model (native default would apply): rejected by header.
  const resume = await f.api('/api/runs', {
    method: 'POST',
    body: { cwd: f.cwd, message: 'Continue?', sessionId: 'retired-external' },
  });
  assert.equal(resume.status, 410, resume.text);
  assert.match(resume.json?.error || '', /Retired provider/, resume.text);
  // Resume naming the retired id explicitly: rejected as well.
  const explicit = await f.api('/api/runs', {
    method: 'POST',
    body: { cwd: f.cwd, message: 'Continue?', sessionId: 'retired-external', model: 'gemini/auto' },
  });
  assert.equal(explicit.status, 410, explicit.text);
  assert.equal(f.runtime.controls.length, 0, 'no fallback to the native runner');
  const after = await readFile(join(f.sessionDir, '2026-retired-external.jsonl'), 'utf8');
  assert.equal(after, before, 'rejected resumes write nothing to the transcript');
});

test('native google key models and removed subscription routes are unaffected', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.api('/api/providers/gemini/status')).status, 404);
  assert.equal(
    (
      await f.api('/api/providers/gemini/health', { method: 'POST', body: {} })
    ).status,
    404,
  );
  const native = await f.api('/api/runs', {
    method: 'POST',
    body: { cwd: f.cwd, message: 'Native prompt', model: 'google/gemini-4-neon' },
  });
  assert.equal(native.status, 201, native.text);
  assert.equal(f.runtime.controls.length, 1);
  assert.equal(f.runtime.controls[0].input.model, 'google/gemini-4-neon');
  f.runtime.controls[0].finish();
});
