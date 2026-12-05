// Only one sidebar menu is open. Keep its opening geometry: a tree refresh can
// replace the trigger and expanding a submenu must not shift the menu upwards.
let opening;
export function positionMenu(menu, anchor, viewport = window.visualViewport) {
  if (menu.hidden) return;
  const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
  const width = viewport?.width || innerWidth, height = viewport?.height || innerHeight;
  menu.style.maxWidth = `${width - 24}px`;
  if (anchor) {
    menu.style.maxHeight = '';
    const { right, bottom } = anchor.getBoundingClientRect();
    opening = { right, bottom, height: menu.offsetHeight };
  }
  const y = Math.max(top + 12, Math.min(top + height - opening.height - 12, opening.bottom + 5));
  menu.style.left = `${Math.max(left + 12, Math.min(left + width - 12, opening.right) - menu.offsetWidth)}px`;
  menu.style.top = `${y}px`;
  menu.style.maxHeight = `${top + height - y - 12}px`;
}
