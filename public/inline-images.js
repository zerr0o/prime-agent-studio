import { t as tr, bindText, bindAttribute } from './i18n.js';
import { openMediaViewer } from './media-viewer.js';

export function bindInlineImages(root, references, { cwd, basePath = '', imageRoot }) {
  const previous = new Map();
  for (const node of imageRoot?.querySelectorAll('[data-image-reference]') || []) {
    const list = previous.get(node.dataset.imageReference) || [];
    list.push(node);
    previous.set(node.dataset.imageReference, list);
  }
  for (const marker of root.querySelectorAll('[data-studio-image]')) {
    const reference = references[Number(marker.dataset.studioImage)];
    if (!reference) {
      marker.remove();
      continue;
    }
    const { href, text } = reference;
    const key = JSON.stringify([cwd, basePath, href, text]);
    const reusable = previous.get(key)?.shift();
    if (reusable) {
      marker.replaceWith(reusable);
      continue;
    }
    const wrapper = document.createElement('span');
    wrapper.className = 'inline-image';
    wrapper.dataset.imageReference = key;
    const caption = text || href.split(/[\\/]/).at(-1) || tr('ui.image_jointe', { value1: 1 });
    const url = new URL('/api/project-files/image', location.origin);
    url.search = new URLSearchParams({ cwd: cwd || '', reference: href, basePath });
    // New messages can reuse a path while an older image is still mounted.
    url.searchParams.set('preview', crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`);
    const local = !/^\/\//.test(href) && !/^[a-z][\w+.-]*:/i.test(href.replace(/^[a-z]:[\\/]/i, ''));
    const isFile = /^file:\/\//i.test(href);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'inline-image-open';
    bindAttribute(button, 'aria-label', () => tr('images.open', { name: caption }));
    const img = document.createElement('img');
    img.alt = caption;
    img.loading = 'lazy';
    const note = document.createElement('span');
    note.className = 'inline-image-note';
    note.textContent = caption;
    wrapper.append(button, note);
    button.append(img);
    marker.replaceWith(wrapper);
    function unavailable(key) {
      button.hidden = true;
      bindText(note, () => `${tr(key)} · ${caption}`);
      if (!wrapper.querySelector('.inline-image-retry') && (local || isFile)) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'inline-image-retry';
        bindText(retry, () => tr('ui.reessayer'));
        retry.onclick = () => {
          retry.remove();
          button.hidden = false;
          note.textContent = caption;
          img.src = url.pathname + url.search;
        };
        wrapper.append(retry);
      }
    }
    if (!local && !isFile) {
      unavailable('images.localOnly');
      continue;
    }
    img.onerror = async () => {
      let key = 'images.unavailable';
      try {
        const response = await fetch(url.pathname + url.search, { method: 'HEAD', cache: 'no-store' });
        if (response.status === 404) key = 'images.missing';
        else if (response.status === 403) key = 'images.outside';
        else if (response.status === 415) key = 'images.unsupported';
      } catch {
        key = 'images.offline';
      }
      unavailable(key);
    };
    img.src = url.pathname + url.search;
    // Every readable inline image of the same rendered message forms one
    // collection, so the viewer arrows walk the message instead of reopening.
    // The scope is read at click time: a re-render moves these wrappers into a
    // fresh `.markdown` root, which a captured `root` would no longer contain.
    button.onclick = () => {
      const scope = wrapper.closest('.markdown') || wrapper.parentElement || root;
      const items = [];
      let position = 0;
      for (const node of scope.querySelectorAll('.inline-image')) {
        const open = node.querySelector('.inline-image-open');
        const picture = open?.querySelector('img');
        if (!open || open.hidden || !picture?.getAttribute('src')) continue;
        if (open === button) position = items.length;
        // The reference key already holds the resolution context, so each item
        // carries the same identity as the conversation media index.
        let context = [];
        try {
          context = JSON.parse(node.dataset.imageReference || '[]');
        } catch {}
        const [itemCwd = cwd || '', itemBase = basePath, reference = ''] = context;
        items.push({
          id: reference ? `ref:${reference}` : picture.src,
          kind: 'image',
          url: picture.src,
          name: picture.alt,
          path: reference || null,
          cwd: itemCwd,
          basePath: itemBase,
          origin: 'inline',
        });
      }
      openMediaViewer(items.length ? items : [{ kind: 'image', url: img.src, name: caption }], position, {
        returnFocus: button,
        // The thumbnail loaded, so a failure here means the file moved since:
        // re-run the inline diagnosis to update the note under the message.
        onError: () => void img.onerror(),
      });
    };
  }
}
