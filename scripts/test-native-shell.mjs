// Isolated cold-launch test. Uses the real launcher, detached backend, private channel and raw host.
// This binary must have been built with the test frontend and a dedicated identifier; no debugger.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, cp, rm, link, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
const exe = resolve(process.env.PRIME_STUDIO_TEST_EXE || 'src-tauri/target/debug/prime-agent-studio.exe');
assert.ok((await readFile(exe)).includes(Buffer.from('com.primeagent.studio.native-test')), 'Refusing non-fixture shell');
const root = await mkdtemp(join(tmpdir(), 'prime-native-shell-'));
const backend = join(root, 'backend'), data = join(root, 'profile'), studio = join(backend, 'studio');
const result = join(data, 'result.json'), serverLog = join(data, 'data/logs/server.log');
let shell;
function stop() { if (shell?.pid && shell.exitCode === null) try { execFileSync('taskkill', ['/PID', String(shell.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {} }
process.on('exit', stop);
try {
  await mkdir(studio, { recursive: true }); await mkdir(data);
  await link(exe, join(root, 'fixture.exe')).catch(() => cp(exe, join(root, 'fixture.exe')));
  await cp(process.execPath, join(backend, 'node.exe'));
  for (const dir of ['lib', 'scripts', 'runtime']) await cp(dir, join(studio, dir), { recursive: true });
  const mode = process.argv.includes('--manager') ? 'manager' : process.argv.includes('--pane') ? 'pane' : 'shell';
  await cp(`scripts/fixtures/native-${mode}-server.mjs`, join(studio, 'server.mjs'));
  await cp('package.json', join(studio, 'package.json'));
  await cp('public', join(studio, 'public'), { recursive: true });
  if (mode === 'pane') {
    await cp('assets',join(studio,'assets'),{recursive:true});
    await cp('server.mjs',join(studio,'production-server.mjs'));
    await cp('index.html',join(studio,'index.html'));
    for (const file of ['marked/lib/marked.esm.js','marked/package.json','dompurify/dist/purify.es.mjs','jsqr/dist/jsQR.js','@highlightjs/cdn-assets/es/highlight.min.js']) {
      const target=join(studio,'node_modules',file);await mkdir(dirname(target),{recursive:true});await cp(join('node_modules',file),target);
    }
  }
  // Resolve package imports through the ancestor of both temporary generations.
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  await writeFile(join(backend, 'desktop-resource.json'), JSON.stringify({ identity: 'b'.repeat(64) }));
  const reservation = createServer(); await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port; await new Promise(r => reservation.close(r)); assert.notEqual(port, 3088);
  // Empty isolated profile: the supported background (Later) path needs no owner component receipt.
  shell = spawn(join(root, 'fixture.exe'), mode === 'pane' ? ['--background'] : [], { cwd: root, stdio: 'ignore', windowsHide: true, env: { ...process.env,
    PRIME_STUDIO_DESKTOP_DATA_ROOT: data, PRIME_STUDIO_DESKTOP_PORT: String(port) } });
  const end = Date.now() + (mode==='manager' ? 85000 : 35000);
  let value, shown = false;
  while (Date.now() < end && shell.exitCode === null) {
    if (mode === 'pane' && !shown) {
      const owner = await readFile(join(data, 'backend.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (owner) {
        assert.equal(owner.reused, false); assert.equal(Number(owner.port), port);
        execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/fixtures/capture-native-pane.ps1', String(shell.pid), '-show'], {windowsHide:true});
        shown = true;
      }
    }
    value = await readFile(result, 'utf8').then(JSON.parse).catch(() => null);
    // Shell checks stale layout after disconnect; the expected EOF can precede its result.
    const diagnostic = mode !== 'manager' && await readFile(join(data, 'desktop-error.log'), 'utf8').catch(() => null);
    if (value || (diagnostic && !(mode === 'shell' && diagnostic.trim() === '[native-browser] disconnected: eof'))) break;
    await delay(100);
  }
  if (!value && mode==='pane') console.error((await readFile(serverLog,'utf8').catch(()=>'' )).split('\n').filter(l=>/Error:|ERR_MODULE_NOT_FOUND|ENOENT/.test(l)).map(l=>l.slice(0,200)).slice(0,3));
  if (!value) console.error({ shell: shell.exitCode, backend: Boolean(await readFile(serverLog).catch(() => null)),
    startup: (await readFile(join(data, 'desktop-error.log'), 'utf8').catch(() => '')).slice(0, 600) });
  assert.equal(value?.ok, true, value?.step || 'Timed out before fixture completed');
  if (mode === 'pane') {
    await mkdir('.local',{recursive:true});
    execFileSync('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/fixtures/capture-native-pane.ps1',String(shell.pid),resolve('.local/b46n-native-tabstrip.png')],{windowsHide:true});
  }
  if (mode !== 'shell') console.log(value.summary);
  else console.log('PASS cold launch, PID+proof, mount, two tabs, exact-origin resource denial, capture, stale layouts, peer loss');
} finally {
  stop(); process.removeListener('exit', stop);
  // Detached backend cleanly exits on fixture completion, or when it sees this marker.
  await writeFile(join(data, 'stop'), '').catch(() => {});
  assert.equal(dirname(root), resolve(tmpdir()));
  await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 125 });
}
