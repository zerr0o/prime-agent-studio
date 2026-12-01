// Real 0.9.8 dispatch and persistence, with a loopback-only provider.
// No real account, paid model, desktop action or user daemon is used.
import assert from 'node:assert/strict';
import { PNG_BASE64 } from './fixtures/pixel.mjs';
import { bounded } from './fixtures/timeout.mjs';
import { createNativeProviderFixture } from './fixtures/native-provider.mjs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverCli } from '../lib/agent.mjs';
import { createLiveSessionClient } from '../lib/live-session-client.mjs';

const cli = discoverCli();
assert.equal(JSON.parse(await readFile(join(cli.packageDir, 'package.json'), 'utf8')).version, '0.9.8');
const { buildSessionContext } = await import(
  pathToFileURL(join(cli.packageDir, 'dist/core/session-manager.js'))
);
const png = PNG_BASE64;
const requestSeen = Promise.withResolvers(),
  replyGate = Promise.withResolvers();
const { root, cwd, agentHome, requests, provider, runtime, store } =
  await createNativeProviderFixture({
    onRequest: async ({ body, requests: seen }) => {
      if (seen.length === 1) {
        requestSeen.resolve(body);
        await replyGate.promise;
      }
    },
    onError: (error) => requestSeen.reject(error),
  });
const events = [],
  report = { root, engine: cli.packageDir };
let client, failure;
try {
  const handle = await bounded(
    runtime.start({
      cwd,
      message: 'IMAGE_TURN_FIXTURE',
      model: 'fixture/plain',
      thinking: 'off',
      images: [{ type: 'image', mimeType: 'image/png', data: png }],
      onEvent: (event) => events.push(event),
    }),
    'start',
    60000,
  );
  const imageRequest = await bounded(requestSeen.promise, 'provider request');
  report.imageRequestModel = imageRequest.model;
  assert.equal(imageRequest.model, 'vision');
  const parts = imageRequest.messages.flatMap((message) =>
    Array.isArray(message.content) ? message.content : [],
  );
  assert.ok(
    parts.some((part) => part.type === 'image_url' && part.image_url?.url === `data:image/png;base64,${png}`),
  );
  report.imageBytesPreserved = true;
  assert.ok(handle.sessionId);
  client = createLiveSessionClient(runtime.getLiveEndpoint());
  const inspector = await bounded(client.getInspector(handle.sessionId, cwd), 'live inspector');
  report.liveConfiguredModel = inspector.state.model;
  assert.equal(inspector.state.model, 'fixture/plain');
  replyGate.resolve();
  const result = await bounded(handle.done, 'image completion');
  assert.equal(result.status, 'completed', result.error);
  const history = await store.history(handle.sessionId);
  const entries = (await readFile(history.file, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  report.studioHistoryModel = history.model;
  report.nativeContextModel = buildSessionContext(entries).model;
  report.persistedModelEntries = entries
    .filter((entry) => entry.type === 'model_change')
    .map(({ provider, modelId }) => ({ provider, modelId }));
  report.assistantModels = entries
    .filter((entry) => entry.type === 'message' && entry.message?.role === 'assistant')
    .map((entry) => entry.message.model);
  const resumed = await bounded(
    runtime.start({
      cwd,
      sessionId: handle.sessionId,
      message: 'TEXT_RESUME_FIXTURE',
      onEvent: (event) => events.push(event),
    }),
    'resume',
    60000,
  );
  const resumedResult = await bounded(resumed.done, 'resumed completion');
  assert.equal(resumedResult.status, 'completed', resumedResult.error);
  report.resumedRequestModels = requests.slice(1).map((request) => request.model);
  const settings = JSON.parse(await readFile(join(agentHome, 'settings.json'), 'utf8'));
  assert.equal(settings.defaultProvider, 'fixture');
  assert.equal(settings.defaultModel, 'plain');
  assert.equal(settings.imageModel, 'fixture/vision');
  report.modelDefaultsPreserved = true;
  assert.deepEqual(report.nativeContextModel, { provider: 'fixture', modelId: 'plain' });
  assert.equal(report.studioHistoryModel, 'fixture/plain');
  assert.ok(report.resumedRequestModels.length > 0);
  assert.ok(report.resumedRequestModels.every((model) => model === 'plain'));
} catch (error) {
  failure = error;
  report.error = String(error.stack || error);
} finally {
  replyGate.resolve();
  client?.close();
  try {
    await bounded(runtime.close(), 'owned runtime cleanup', 30000);
    report.runtimeClosed = true;
  } catch (error) {
    failure ||= error;
    report.cleanupError = String(error);
  }
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
  report.providerClosed = true;
  if (report.runtimeClosed) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    report.tempRootRemoved = true;
  }
  report.passed = !failure;
  const evidence = resolve(
    process.env.PRIME_STUDIO_IMAGE_PROOF_REPORT || 'test-results/engine-0.9.8/image-routing-native.json',
  );
  await mkdir(join(evidence, '..'), { recursive: true });
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
if (failure) process.exitCode = 1;
