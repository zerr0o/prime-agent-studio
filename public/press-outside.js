/**
 * Calls `close` at the first press beside `inside()`. It is heard before anything else: the canvas
 * keeps the clicks and the focus for itself. A press in the frame of a preview only takes the focus
 * away. A field in use, as the choice of a color, keeps its menu when that happens.
 */
export function onPressOutside(inside, close, { signal } = {}) {
  // A menu opened at the pointer has a point for anchor, not an element.
  const press = ({ target }) => [...inside()].some((node) => node?.contains?.(target)) || close();
  const leave = () => document.activeElement?.matches('input:not([type=checkbox])') || close();
  window.addEventListener('pointerdown', press, { capture: true, signal });
  window.addEventListener('blur', leave, { signal });
}
