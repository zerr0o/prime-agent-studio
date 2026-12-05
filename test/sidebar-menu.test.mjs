import test from 'node:test';
import assert from 'node:assert/strict';
import { positionMenu } from '../public/sidebar-menu.js';

test('expanded sidebar menus keep their opening position even when the row is gone', () => {
  let rect = { right: 480, bottom: 510 };
  const menu = { style: {}, offsetWidth: 248, offsetHeight: 240 };
  const viewport = { width: 500, height: 600 };
  positionMenu(menu, { getBoundingClientRect: () => rect }, viewport);
  assert.deepEqual(menu.style, { left: '232px', top: '348px', maxWidth: '476px', maxHeight: '240px' });
  rect = { right: 0, bottom: 0 };
  menu.offsetHeight = 440;
  positionMenu(menu, null, viewport);
  assert.equal(menu.style.left, '232px');
  assert.equal(menu.style.top, '348px');
  positionMenu(menu, null, { width: 320, height: 220, offsetTop: 20, offsetLeft: 8 });
  assert.deepEqual(menu.style, { left: '68px', top: '32px', maxWidth: '296px', maxHeight: '196px' });
});
