import { showLinkMenu } from './file-links.js';
import { t as tr } from './i18n.js';

/** `browse` is missing where Studio has no page to show it in. */
export const webLinkActions = (url, open, { browse, copy }) => [
  [() => tr('links.open'), open],
  ...(browse ? [[() => tr('links.open_inside'), () => browse(url)]] : []),
  [() => tr('links.copy'), () => copy(url)],
];

/** Every link to a site has a menu, wherever it is: a right click, or a finger that stays on it. */
export function installWebLinkMenu(links) {
  document.addEventListener(
    'contextmenu',
    (event) => {
      const link = event.target.closest?.('a[target="_blank"]');
      if (!/^https?:$/.test(link?.protocol)) return;
      // Over selected text, the menu of the browser: it copies the selection.
      const selection = getSelection();
      if (!selection.isCollapsed && selection.containsNode(link, true)) return;
      event.preventDefault();
      event.stopPropagation();
      // Its conversation becomes the active one: the page opens in the browser of that one.
      link.focus({ preventScroll: true });
      showLinkMenu(link, link.href, webLinkActions(link.href, () => link.click(), links), event.clientX, event.clientY);
    },
    true,
  );
}
