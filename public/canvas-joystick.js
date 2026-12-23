// Virtual joystick of the canvas: while Control is held, the distance between the
// pointer and the point where it was pressed drives the camera, without a drag.
const DEAD_ZONE = 10;
// Screen pixels per second, for each pixel beyond the dead zone.
const GAIN = 5;
// A shortcut such as Control + C is over before the joystick starts.
const HOLD_MS = 150;

export function joystickSpeed(dx, dy) {
  const length = Math.hypot(dx, dy);
  const gain = length > DEAD_ZONE ? GAIN * (1 - DEAD_ZONE / length) : 0;
  return { x: dx * gain, y: dy * gain };
}

/**
 * `start` and `stop` bracket the travel; the canvas reads `travel` once per frame.
 * `stop` receives the point aimed at, the centre of the ring, when the key was let
 * go, and nothing when interrupted.
 */
export function createJoystick(host, { isFree, start, stop }) {
  const node = document.createElement('div');
  node.className = 'canvas-joystick';
  node.append(document.createElement('i'), document.createElement('b'));
  let pointer = null;
  let anchor = null;
  let pressed = 0;
  let steering = false;

  function press() {
    anchor = pointer;
    pressed = performance.now();
  }
  function release(aimed = false) {
    const at = aimed ? anchor : null;
    anchor = null;
    if (!steering) return;
    steering = false;
    node.remove();
    stop(at);
  }
  window.addEventListener('pointermove', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (!anchor) return;
    // The key can be released while another window has the focus.
    if (!event.ctrlKey) return release();
    if (steering || performance.now() - pressed < HOLD_MS || !isFree()) return;
    if (Math.hypot(pointer.x - anchor.x, pointer.y - anchor.y) <= DEAD_ZONE) return;
    steering = true;
    const surface = host.getBoundingClientRect();
    node.style.translate = `${anchor.x - surface.left}px ${anchor.y - surface.top}px`;
    host.append(node);
    start();
  });
  window.addEventListener(
    'keydown',
    (event) => {
      // Any other key makes it a shortcut, AltGr included: wait for the next press.
      if (event.key !== 'Control') return release();
      if (event.repeat || event.altKey || event.shiftKey || event.metaKey || !pointer || !isFree()) return;
      if (host.contains(document.elementFromPoint(pointer.x, pointer.y))) press();
    },
    true,
  );
  window.addEventListener('keyup', (event) => event.key === 'Control' && release(true), true);
  window.addEventListener('blur', () => release());
  window.addEventListener('pointerdown', () => release(), true);
  // Control and wheel still zooms: the joystick starts again from there.
  window.addEventListener(
    'wheel',
    () => {
      if (!anchor) return;
      release();
      press();
    },
    { capture: true, passive: true },
  );

  return {
    release,
    travel(elapsed) {
      const by = { x: pointer.x - anchor.x, y: pointer.y - anchor.y };
      node.style.setProperty('--length', `${Math.hypot(by.x, by.y)}px`);
      node.style.setProperty('--angle', `${Math.atan2(by.y, by.x)}rad`);
      const speed = joystickSpeed(by.x, by.y);
      return { x: (speed.x * elapsed) / 1000, y: (speed.y * elapsed) / 1000 };
    },
  };
}
