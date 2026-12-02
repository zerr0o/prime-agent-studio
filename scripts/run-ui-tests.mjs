// Run every standalone UI script one at a time and print a pass/fail summary.
// Usage: npm run test:ui:all [-- name-filter ...]
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const scripts = readdirSync(dir)
  .filter((name) => /^test-(.+-)?ui\.mjs$/.test(name))
  .filter((name) => !filters.length || filters.some((filter) => name.includes(filter)));
const failed = [];
for (const name of scripts) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [join(dir, name)], { cwd: join(dir, '..'), encoding: 'utf8', windowsHide: true });
  const ok = result.status === 0;
  if (!ok) failed.push(name);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
  if (!ok) console.log((result.stderr || result.stdout || '').trim().split('\n').slice(0, 12).join('\n'));
}
console.log(`\n${scripts.length - failed.length}/${scripts.length} UI scripts passed.`);
if (failed.length) console.log('Failed: ' + failed.join(', '));
process.exitCode = failed.length ? 1 : 0;
