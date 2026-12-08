// Shared dock-aware helpers for sidebar-owned UI scripts (docked workspace 4.3+).
// Classic/mobile layouts keep the legacy #composer/#send-button hosts; a focused
// docked conversation tab owns its composer in .cvw-shell[data-view].
import { closeDockTab } from './dock-menu.mjs';
import { expect } from '@playwright/test';

export const roadmapPanel = (page) => page.locator('#roadmap-panel');

export async function focusedComposer(page) {
  const id = await page.evaluate(() => {
    const tab = document.querySelector('.dock-tab.is-conversation.is-focused');
    return tab && tab.offsetParent ? tab.dataset.dockTab : 'conversation';
  });
  return id === 'conversation'
    ? page.locator('#composer')
    : page.locator(`.cvw-shell[data-view="${id}"] [data-cvw="composer"]`);
}

export async function focusedMessages(page) {
  const id = await page.evaluate(() => {
    const tab = document.querySelector('.dock-tab.is-conversation.is-focused');
    return tab && tab.offsetParent ? tab.dataset.dockTab : 'conversation';
  });
  return id === 'conversation'
    ? page.locator('#messages')
    : page.locator(`.cvw-shell[data-view="${id}"] .messages`);
}

export async function focusedSendButton(page) {
  const id = await page.evaluate(() => {
    const tab = document.querySelector('.dock-tab.is-conversation.is-focused');
    return tab && tab.offsetParent ? tab.dataset.dockTab : 'conversation';
  });
  return id === 'conversation'
    ? page.locator('#send-button')
    : page.locator(`.cvw-shell[data-view="${id}"] [data-cvw="send"]`);
}

export async function focusedStopButton(page) {
  const id = await page.evaluate(() => {
    const tab = document.querySelector('.dock-tab.is-conversation.is-focused');
    return tab && tab.offsetParent ? tab.dataset.dockTab : 'conversation';
  });
  return id === 'conversation'
    ? page.locator('#stop-button')
    : page.locator(`.cvw-shell[data-view="${id}"] [data-cvw="stop"]`);
}

// The docked roadmap host hides the panel's own expand/close actions by design
// (docking.css, updatePresentation); the dock tab chrome owns the close control.
export async function closeRoadmap(page, panel = roadmapPanel(page)) {
  if (await page.locator('button[data-dock-tab="roadmap"]').isVisible()) await closeDockTab(page, 'roadmap');
  else await panel.getByRole('button', { name: 'Fermer la roadmap', exact: true }).click();
  await expect(panel).toBeHidden();
}

export async function ensureRoadmapOpen(page, panel = roadmapPanel(page)) {
  if (await panel.isHidden()) await page.locator('#open-roadmap').click();
  await expect(panel).toBeVisible();
}
