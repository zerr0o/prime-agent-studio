// The browser of a conversation with the real Rust engine and the real Studio server. The pages are
// real too, in a Chromium that plays the Windows application. Local model, no account, no cost.
// npm run setup:runtime && node scripts/test-rust-browser-native.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createNativeApp } from './fixtures/native-app.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const chromium = await launchStudioBrowser();
const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl);
const environment = rustTestEnvironment({
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
});
for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
Object.assign(process.env, environment);
const dataDir = join(root, 'studio');
await mkdir(dataDir, { recursive: true });
await writeFile(
  join(dataDir, 'subagent-defaults.json'),
  JSON.stringify({ version: 1, revision: 'test', global: { model: 'fixture/demo', thinking: '' }, projects: {} }),
);
let slow;
const site = createServer((request, response) => {
  if (request.url === '/lente') return void (slow = response);
  if (request.url === '/rapport') return void response.writeHead(200, { 'content-disposition': 'attachment' }).end('rapport');
  response.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
  response.end(`<!doctype html><html lang="fr"><title>Fiche</title><h1>Fiche d’essai</h1>
<input aria-label="Nom"> <button onclick="total.textContent='Total : '+ ++this.value" value="0">Ajouter</button> <p id="total">Total : 0</p>
<button onclick="piece.click()">Joindre</button><input type="file" id="piece" hidden onchange="this.files[0].text().then(text=>total.textContent='Reçu : '+text)"> <a href="/rapport">Rapport</a>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const page = `http://127.0.0.1:${site.address().port}`;
const native = createNativeApp(chromium);
const app = createApp({ initialCwd: cwd, agentHome, sessionDir, dataDir, connectNative: native.connectNative });
await app.store.project({ cwd });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${app.server.address().port}`;
const started = Date.now();
const pass = (label) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);
async function api(method, path, body) {
  const response = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}
async function until(check, label, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}`);
}
const start = async (message, options = {}) => {
  const { id } = await api('POST', '/api/runs', { cwd, message, model: 'fixture/demo', ...options });
  return app.runs.get(id);
};
const finished = async (run, status = 'completed') => {
  await until(() => run.finished, 'the end of the run');
  assert.equal(run.status, status, run.error);
  return run;
};
const output = (run) =>
  JSON.stringify(run.events.since(0).entries.map(({ item }) => item).filter((item) => item.kind === 'tool_end').map((item) => item.result));
const systemOf = (request) => JSON.stringify(request.messages[0]);

try {
  const off = await finished(await start(`Utilise le navigateur ${page}/`));
  assert.match(output(off), /Browser is off\. Enable Navigateur in Studio\./);
  assert.match(systemOf(provider.requests[0]), /turn on the browser option/);
  assert.doesNotMatch(systemOf(provider.requests[0]), /browser_open/);
  pass('browser off: the agent says how to turn it on, nothing opens');

  const { sessionId } = off;
  await api('POST', '/api/browser/permission', { sessionId, enabled: true });
  let calls = provider.requests.length;
  let run = await finished(await start(`Ouvre la page ${page}/`, { sessionId }));
  assert.match(systemOf(provider.requests[calls]), /browser_open\(url: str\)/);
  assert.match(systemOf(provider.requests[calls]), /browser_tab_new\(url\?: str\)/);
  assert.doesNotMatch(systemOf(provider.requests[calls]), /turn on the browser option/);
  run = await finished(await start('Appuie sur une touche', { sessionId }));
  assert.match(output(run), /Affichez le (?:navigateur|volet)/);
  pass('browser on: described to the agent; a key needs the page on screen, in the language of the user');

  // Studio in the window of the application, on this conversation.
  const pc = await (await chromium.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' })).newPage();
  const errors = [];
  pc.on('pageerror', (error) => errors.push(String(error)));
  await native.attach(pc);
  await pc.goto(url);
  await pc.locator('.session-row').first().click();
  run = await finished(await start(`Utilise le navigateur ${page}/`, { sessionId }));
  assert.match(output(run), /Untrusted website content/);
  assert.match(output(run), /Total : 1/);
  assert.match(output(run), /= \\+"Ada\\+"/);
  assert.equal(await native.page(sessionId).title(), 'Fiche');
  // The model sees the page itself, reduced as the engine does for any image.
  const [image] = JSON.stringify(provider.requests.at(-1).messages).match(/data:image\/(?:png|jpeg);base64,[^"]{400,}/) || [];
  assert.ok(image?.length < 360000);
  pass('open, read, type, click, screenshot: on a real page, and the model sees the image');

  await writeFile(join(cwd, 'note.txt'), 'une note du projet');
  run = await finished(await start('Joins une note', { sessionId }));
  assert.match(output(run), /Only a file of the project folder/);
  assert.match(output(run), /Reçu : une note du projet/);
  assert.match(output(run), /Refused: only the user can download/);
  pass('a page gets a file of the project, none of the rest of the PC, and the agent downloads nothing');

  await pc.locator('.browser-panel:visible').first().waitFor();
  await pc.screenshot({ path: join(root, 'studio.png') });
  pass('Studio shows the browser by itself when the agent opens a page');

  run = await finished(await start('Appuie sur une touche', { sessionId }));
  assert.match(output(run), /\\"action\\":\\"press\\"/);
  assert.deepEqual(errors, []);
  await pc.close();

  await finished(await start('Confie le navigateur', { sessionId }));
  const child = provider.requests.findLast((request) => /Liste les onglets/.test(JSON.stringify(request.messages)) && !/Confie/.test(JSON.stringify(request.messages)));
  assert.match(JSON.stringify(child.messages.at(-1)), new RegExp(`${page}/`));
  pass('a sub-agent shares the browser of the conversation');

  await api('PATCH', '/api/studio-preferences', { askBeforeNewDomain: true });
  for (const [choice, expected] of [
    ['deny', /Navigation blocked/],
    ['once', /navigated\W+true/],
  ]) {
    run = await start(`Ouvre la page ${page}/`, { browser: true });
    const request = await until(() => run.interactions.find((item) => item.status === 'pending'), 'the approval');
    assert.match(request.title, /127\.0\.0\.1/);
    const value = request.options[['once', 'always', 'deny'].indexOf(choice)];
    await api('POST', `/api/runs/${run.id}/interactions`, { id: request.id, response: { value } });
    await finished(run);
    assert.match(output(run), expected);
  }
  await api('PATCH', '/api/studio-preferences', { askBeforeNewDomain: false });
  pass('a new site asks the user first, when this is their choice');

  run = await start(`Ouvre la page ${page}/lente`, { browser: true });
  await until(() => slow, 'the slow page');
  const stopping = Date.now();
  await api('POST', `/api/runs/${run.id}/stop`);
  await finished(run, 'stopped');
  assert.ok(Date.now() - stopping < 6000);
  slow.end();
  pass(`stop while a page loads: ${Date.now() - stopping} ms`);

  await native.setOpen(false);
  run = await finished(await start(`Ouvre la page ${page}/`, { sessionId: run.sessionId }));
  assert.match(output(run), /Native desktop browser unavailable|not paired|disconnected/i);
  pass('Windows application closed: the agent is told, the turn goes on');
} catch (error) {
  console.error(root);
  throw error;
} finally {
  await app.close();
  for (const server of [provider.server, site]) {
    server.closeAllConnections();
    server.close();
  }
  await chromium.close();
}
console.log('Rust engine browser integration PASS', root);
process.exit(0);
