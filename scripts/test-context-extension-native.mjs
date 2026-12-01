// Real 0.9.8 resume through the Studio runtime: the context extension shortens kernel name lists in the request only.
// No real account, paid model, desktop action or user daemon is used.
import assert from 'node:assert/strict';
import { bounded } from './fixtures/timeout.mjs';
import { createNativeProviderFixture } from './fixtures/native-provider.mjs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { discoverCli } from '../lib/agent.mjs';

const cli = discoverCli();
assert.equal(JSON.parse(await readFile(join(cli.packageDir, 'package.json'), 'utf8')).version, '0.9.8');
const { root, cwd, requests, provider, runtime, store } = await createNativeProviderFixture();
const report = { root, engine: cli.packageDir };
let failure;
const names = Array.from({ length: 60 }, (_, i) => `proof_var_${i}`).join(', ');
try {
  const first = await bounded(
    runtime.start({ cwd, message: 'FIRST_TURN_FIXTURE', model: 'fixture/plain', thinking: 'off' }),
    'start',
    60000,
  );
  assert.equal((await bounded(first.done, 'first completion')).status, 'completed');
  const history = await store.history(first.sessionId);
  const lines = (await readFile(history.file, 'utf8')).trim().split('\n');
  const last = JSON.parse(lines.at(-1));
  const notice = `[python-state-restored]\n\nYour Python kernel state was revived from your previous session. These names are available again: ${names}.`;
  await writeFile(
    history.file,
    lines.join('\n') +
      '\n' +
      JSON.stringify({
        type: 'custom_message',
        customType: 'ipython_state_restored',
        content: notice,
        display: true,
        details: { restored: true },
        id: 'ctxproof1',
        parentId: last.id,
        timestamp: new Date().toISOString(),
      }) +
      '\n',
  );
  const resumed = await bounded(
    runtime.start({ cwd, sessionId: first.sessionId, message: 'RESUME_FIXTURE' }),
    'resume',
    60000,
  );
  assert.equal((await bounded(resumed.done, 'resumed completion')).status, 'completed');
  const sent = JSON.stringify(requests.at(-1).messages);
  report.requests = requests.length;
  report.shortened = sent.includes('60 names are available again; run dir() in the kernel to list them.');
  report.fullListSent = sent.includes('proof_var_59');
  const persisted = await readFile(history.file, 'utf8');
  report.persistedUnchanged = persisted.includes('proof_var_59');
  assert.ok(report.shortened, 'request must carry the shortened notice');
  assert.equal(report.fullListSent, false);
  assert.ok(report.persistedUnchanged, 'native session must keep the full list');
} catch (error) {
  failure = error;
  report.error = String(error.stack || error);
} finally {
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
  const evidence = resolve('test-results/context-hygiene/native-proof.json');
  await mkdir(join(evidence, '..'), { recursive: true });
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
if (failure) process.exitCode = 1;
