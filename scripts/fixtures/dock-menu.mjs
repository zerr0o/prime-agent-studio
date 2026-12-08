// Target the tab, not the group bar: an inactive tab must keep its own commands.
export async function openDockMenu(page, { group, tab } = {}) {
  const scope = group ? page.locator(`[data-dock-group="${group}"]`) : page;
  const target = tab ? scope.locator(`button[data-dock-tab="${tab}"]`) : scope.locator('button[data-dock-tab][aria-selected="true"]').first();
  await target.click({ button: 'right' });
  const menu = page.locator('#docking-context-menu');
  await menu.waitFor({ state: 'visible' });
  return menu;
}

export async function closeDockTab(page, tab) {
  const menu = await openDockMenu(page, { tab });
  await menu.locator(`[data-dock-close="${tab}"]`).click();
}
