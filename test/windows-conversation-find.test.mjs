import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Windows leaves Ctrl+F available to the conversation keydown handler', async () => {
  const source = await readFile(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8');
  const start = source.indexOf('AcceleratorKeyPressedEventHandler::create');
  const end = source.indexOf('add_AcceleratorKeyPressed', start);
  assert.ok(start >= 0 && end > start);
  // F11 comes first, and only F11 is kept from the page.
  const handler = source.slice(source.indexOf('key != 0x46', start), end);
  assert.match(handler, /0x46/);
  assert.match(handler, /SetIsBrowserAcceleratorKeyEnabled\(false\)/);
  assert.doesNotMatch(handler, /SetHandled\(true\)|\.eval\(/);
});
