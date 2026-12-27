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

async function layoutDialog(page) {
  const dialog = page.locator('#docking-settings');
  if (!(await dialog.isVisible())) await page.locator('#open-docking').click();
  return dialog;
}
/** The card of a saved layout, or of the default one. */
export const layoutCard = (page, name = '') => page.locator(`.docking-card-load[data-layout="${name}"]`);
/** Picking a layout applies it and closes the dialog. */
export async function useLayout(page, name) {
  const dialog = await layoutDialog(page);
  await layoutCard(page, name).click();
  await dialog.waitFor({ state: 'hidden' });
}
/** Names the layout on screen. A name already taken asks before replacing. */
export async function saveLayout(page, name) {
  await layoutDialog(page);
  if (!(await page.locator('#docking-save-form').isVisible())) await page.locator('#docking-new-layout').click();
  await page.locator('#docking-preset-name').fill(name);
  await page.locator('#docking-save-layout').click();
}

export async function seedSelection(layoutDefault, context, selection, { docked = true } = {}) {
  await context.addInitScript(
    ({ sel, dockedMode, layout }) => {
      if (!localStorage.getItem('prime-studio.selection'))
        localStorage.setItem('prime-studio.selection', JSON.stringify(sel));
      // Deterministic dock preference without touching the DOM: an explicit
      // opt-out (enabled:false) keeps the classic baseline undocked, while a
      // missing envelope exercises the default-ON path for fresh profiles.
      if (!dockedMode && !localStorage.getItem('prime-studio.docking.layout'))
        localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
    },
    { sel: selection, dockedMode: docked, layout: { ...layoutDefault, enabled: false } },
  );
}

// previewSelector defaults to the pane zone preview; tab-BAR drops show the
// insertion marker instead (public/docking.js showDropPreview; T3 documents
// the contract: bar drag -> insertion marker, zone preview stays hidden).
export async function manualDrag(page, fromBox, toBox, observePreview, previewSelector = '.dock-drop-preview') {
  await page.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2);
  await page.mouse.down();
  const steps = 10;
  let previewSeen = false;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      fromBox.x + ((toBox.x - fromBox.x) * i) / steps,
      fromBox.y + ((toBox.y - fromBox.y) * i) / steps,
      { steps: 2 },
    );
    if (observePreview && i === Math.floor(steps / 2)) {
      previewSeen = await page
        .locator(previewSelector)
        .isVisible()
        .catch(() => false);
    }
  }
  // Chromium native HTML5 DnD: repeat the final move onto the new target so
  // dragover hit-testing engages before mouse.up fires drop.
  await page.mouse.move(toBox.x, toBox.y);
  await page.mouse.move(toBox.x, toBox.y);
  if (observePreview && !previewSeen)
    previewSeen = await page
      .locator(previewSelector)
      .isVisible()
      .catch(() => false);
  await page.mouse.up();
  return previewSeen;
}
