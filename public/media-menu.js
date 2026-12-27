import { placeViewportMenu } from './file-links.js';
import { webLinkActions } from './web-links.js';
import { onPressOutside } from './press-outside.js';
import { t as tr } from './i18n.js';

let closeCurrent;
export function mediaMenu(event, tile, item, { api, onReference, context, toast, links }) {
  event.preventDefault();
  event.stopPropagation();
  closeCurrent?.();
  const menu = document.createElement('div');
  menu.className = 'popover-menu inspector-file-menu file-link-menu media-context';
  menu.setAttribute('role', 'menu');
  const controller = new AbortController();
  const close = () => {
    controller.abort();
    menu.remove();
    closeCurrent = null;
  };
  closeCurrent = close;
  function action(label, fn, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = label;
    button.disabled = disabled;
    button.onclick = async () => {
      close();
      if (!tile.isConnected) return;
      try {
        await fn();
      } catch (e) {
        toast(e.message, true);
      }
    };
    menu.append(button);
  }
  if (item.kind === 'link')
    for (const [label, run] of webLinkActions(item.url, () => tile.click(), links)) action(label(), run);
  else {
    action(tr('ui.ouvrir'), () => tile.click());
    action(
      tr('ui.ouvrir_le_dossier'),
      () =>
        api('/api/projects/open', {
          method: 'POST',
          body: { cwd: item.cwd, reference: item.path, basePath: item.basePath || '' },
        }),
      !item.path || context.remote || context.readOnly || context.nativeFileOpen === false,
    );
  }
  action(tr('mediaPanel.reference'), () => onReference(item), context.readOnly);
  document.body.append(menu);
  placeViewportMenu(menu, event.clientX, event.clientY);
  const options = { signal: controller.signal, capture: true };
  onPressOutside(() => [menu], close, controller);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        tile.focus({ preventScroll: true });
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const choices = [...menu.querySelectorAll('button:enabled')];
        choices[
          (choices.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) %
            choices.length
        ].focus();
      }
    },
    options,
  );
  menu.addEventListener(
    'focusout',
    (e) => {
      if (!menu.contains(e.relatedTarget)) close();
    },
    options,
  );
  menu.firstChild.focus({ preventScroll: true });
}
