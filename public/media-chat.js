import { marked } from '/vendor/marked.js';
import { loadConversationMedia, normalizeReference, resolveMediaUrl, mediaKindFor } from './media-index.js';
import { openMediaViewer } from './media-viewer.js';

// Open the clicked asset immediately. History is needed only for navigation.
export function createChatMedia({ api, getOwner, check, getContext, toast }) {
  let generation = 0;
  return (button, reference, fallback) => {
    if (!button?.closest('.conversation-scroll')) return fallback();
    const path = reference && normalizeReference(reference);
    const kind = path ? mediaKindFor({ path }) : 'image';
    if (kind !== 'image' && kind !== 'video') return fallback();
    const owner = getOwner(button);
    if (!owner) return fallback();
    const { id, cwd, live } = owner;
    const messageId = button.closest('[data-message-id]')?.dataset.messageId;
    const slot = Number(button.dataset.attachmentIndex);
    const img = button.querySelector('img');
    const src = img?.src;
    if (!src && !path) return fallback();
    const token = ++generation;
    const current = () => token === generation;
    const initial = {
      kind,
      path,
      cwd,
      url: src,
      name: path?.split(/[\\/]/).pop() || img?.alt,
      origin: path ? 'inline' : 'attachment',
    };
    return openMediaViewer([initial], 0, {
      api,
      toast,
      context: () => ({ ...getContext(), cwd }),
      returnFocus: button,
      resolve: (item) => resolveMediaUrl(item, { api }),
      onClose: () => {
        if (current()) generation++;
      },
      async loadCollection() {
        const { items } = await loadConversationMedia({
          api,
          marked,
          id,
          cwd,
          live,
          mediaOnly: true,
          keepAttachments: true,
          isCurrent: current,
        });
        if (!current()) return;
        const visuals = items.filter((i) => i.kind === 'image' || i.kind === 'video');
        const available = await Promise.all(visuals.map((i) => !i.path || check(i)));
        const gallery = visuals.filter((_, i) => available[i]);
        const index = gallery.findIndex((item) =>
          path
            ? item.path === path
            : (messageId && item.messageId === messageId && item.attachmentIndex === slot) ||
              (src &&
                (item.url === src ||
                  item.thumbnailUrl === src ||
                  (item.attachment?.data && src.endsWith(item.attachment.data)))),
        );
        if (current() && index >= 0) return { items: gallery, index };
      },
    });
  };
}
