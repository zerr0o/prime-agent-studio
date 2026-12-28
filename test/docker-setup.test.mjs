import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wait } from './helpers.mjs';
import { fakeTailscale } from './fixtures/tailscale.mjs';
import { preferencesFixture } from '../scripts/preview-preferences.mjs';

const until = async (done) => {
  for (let i = 0; i < 150 && !done(); i++) await wait(100);
  assert.ok(done());
};
const SCRIPT = fileURLToPath(new URL('../docker/setup.mjs', import.meta.url));

test('the setup of a server leads to its address and its access code, one link at a time', async (t) => {
  const beside = await mkdtemp(join(tmpdir(), 'studio-setup-'));
  t.after(() => rm(beside, { recursive: true, force: true }));
  const f = await preferencesFixture({ beside });
  t.after(() => f.close());
  const says = (name, value) => writeFile(join(beside, `${name}.json`), JSON.stringify(value));
  const run = (...args) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, PORT: new URL(f.url).port },
      windowsHide: true,
    });
    t.after(() => child.kill());
    const shown = { text: '', ended: new Promise((done) => child.on('close', done)) };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (shown.text += data));
    return shown;
  };
  const tailscale = fakeTailscale();
  const { CertDomains, ...status } = JSON.parse(await tailscale.run(['status']));

  await says('status', { BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/1a2b3c' });
  const first = run('fr');
  await until(() => first.text.includes('https://login.tailscale.com/a/1a2b3c'));
  await says('status', status);
  await until(() => first.text.includes('https://login.tailscale.com/admin/dns'));
  await says('serve', {
    TCP: { 443: { HTTPS: true } },
    Web: { 'studio.taildemo.ts.net:443': { Handlers: { '/': { Proxy: 'http://studio:3090' } } } },
  });
  await says('status', { ...status, CertDomains });
  assert.equal(await first.ended, 0, first.text);
  assert.ok(first.text.includes(tailscale.origin));
  const [, code] = /Code d’accès : (\d{8})/.exec(first.text);
  assert.equal(first.text.split('/a/1a2b3c').length, 2, 'each link once');

  const again = run();
  assert.equal(await again.ended, 0, again.text);
  assert.ok(again.text.includes(tailscale.origin) && !/Access code: \d/.test(again.text));
  const changed = run('code');
  assert.equal(await changed.ended, 0, changed.text);
  assert.notEqual(/Access code: (\d{8})/.exec(changed.text)[1], code);
});
