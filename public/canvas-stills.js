// Still pictures of the windows of the canvas: the messages in view and the message
// box of a conversation, or a whole tool, without their behavior. A window shows its
// picture from afar, and at once when the user comes closer, until the real thing is
// ready.
// Kept in memory only, and only for the closest windows.
import { drawnScale } from './conversation-window.js';

export const MAX_STILLS = 80;
const idle = (run) =>
  window.requestIdleCallback ? requestIdleCallback(run, { timeout: 1500 }) : setTimeout(run, 50);

/** Copies a node as it looks: what was typed, drawn or scrolled, but no identity. */
function copy(node) {
  const clone = node.cloneNode(true);
  for (const each of [clone, ...clone.querySelectorAll('[id], [name]')]) {
    each.removeAttribute('id');
    // Two groups of the same name would share one choice.
    each.removeAttribute('name');
  }
  const [from, to] = [node, clone].map((root) => [...root.querySelectorAll('*')]);
  from.forEach((source, index) => {
    const target = to[index];
    if (source.matches('textarea, select, input:not([type="file"], [type="password"])')) {
      target.value = source.value;
      target.checked = source.checked;
    } else if (source.matches('canvas')) target.getContext('2d').drawImage(source, 0, 0);
    // A node taken out of the page forgets it as well.
    source.place = target.place = (source.scrollTop || source.scrollLeft) && [
      source.scrollLeft,
      source.scrollTop,
    ];
  });
  return clone;
}

export function scrollBack(root) {
  for (const node of root.querySelectorAll('*')) if (node.place) node.scrollTo(...node.place);
}

/**
 * Chrome lays out and paints again, at each step of the camera, every window that
 * holds a list to choose from. A plain text of the same size stands in for it.
 */
export function replaceLists(root, put) {
  const lists = [...root.querySelectorAll('select')].filter((list) => list.offsetWidth);
  const looks = lists.map((list) => {
    const { font, color, background, border, borderRadius, margin, paddingLeft } = getComputedStyle(list);
    return {
      ...{ font, color, background, border, borderRadius, margin },
      // Chrome keeps the text of a list 4px away from its padding.
      paddingLeft: `calc(${paddingLeft} + 4px)`,
      width: `${list.offsetWidth}px`,
      height: `${list.offsetHeight}px`,
    };
  });
  lists.forEach((list, index) => {
    const plain = document.createElement('span');
    plain.className = 'canvas-list-text';
    plain.textContent = list.selectedOptions[0]?.textContent;
    Object.assign(plain.style, looks[index]);
    put(list, plain);
  });
}

/**
 * `load` gives the last messages of a conversation, `render` draws messages in a
 * root, `box` makes a message box, `isFree` tells when the surface is at rest.
 */
export function createStills({ load, render, box, isFree }) {
  let queue = [];
  let working = 0;

  function blank() {
    const still = document.createElement('div');
    still.className = 'canvas-window-still';
    still.inert = true;
    still.setAttribute('aria-hidden', 'true');
    return still;
  }
  /** `parts` replaces the ones of an empty conversation, `below` is the gap under the last one. */
  function compose(foot, parts, below = 0) {
    const still = blank();
    still.innerHTML = `<div class="cvw-shell dock-panel"><div class="cvw-bg"><div class="cvw-scroller conversation-scroll">
      <div class="cvw-messages messages"></div><div class="cvw-questions questions"></div></div></div></div>`;
    if (parts) {
      parts.at(-1).style.marginBottom = `${below}px`;
      still.querySelector('.conversation-scroll').replaceChildren(...parts);
    }
    still.querySelector('.cvw-bg').append(foot);
    return still;
  }
  function show(item, still, version) {
    for (const node of still.querySelectorAll('[hidden], .sr-only')) node.remove();
    item.still?.remove();
    item.still = still;
    item.pictured = version;
    item.node.append(still);
    replaceLists(still, (list, plain) => list.replaceWith(plain));
    scrollBack(still);
  }
  // Only what can be seen is kept: a picture stays light, whatever the history.
  function inView(scroller, parts) {
    const box = scroller.getBoundingClientRect();
    return [...parts].filter((part) => {
      const rect = part.getBoundingClientRect();
      return rect.height && rect.bottom > box.top && rect.top < box.bottom;
    });
  }

  /** Takes the picture of the real thing, as the user leaves it. */
  function capture(item) {
    if (item.tool) {
      const still = blank();
      still.append(copy(item.body.firstElementChild));
      return show(item, still, item.version);
    }
    const scroller = item.body.querySelector('.conversation-scroll');
    const messages = scroller.querySelector('.messages');
    const rows = inView(scroller, messages.children);
    // The messages, but also the welcome screen or a question waiting below.
    const parts = inView(scroller, scroller.children);
    // Nothing to see yet: what was prepared before is better.
    if (!parts.length || (!rows.length && item.sessionId)) return;
    const copies = parts.map((part) => {
      if (part !== messages) return copy(part);
      const kept = part.cloneNode(false);
      kept.removeAttribute('id');
      kept.append(...rows.map(copy));
      return kept;
    });
    // What is cut below the last message goes with the gap.
    const last = parts.at(-1) === messages ? rows.at(-1) : parts.at(-1);
    if (last !== parts.at(-1)) copies.at(-1).style.paddingBottom = 0;
    const below =
      (scroller.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom) / drawnScale(scroller);
    const foot = item.body.querySelector('.composer-area');
    // The message box of the first tab is styled by its identity: a plain one looks the same.
    const own = foot.classList.contains('cvw-composer-area');
    show(item, compose(own ? copy(foot) : box(item), copies, below), item.version);
  }

  async function prepare(item) {
    const { version } = item;
    const messages = item.sessionId ? await load(item) : [];
    await new Promise((done) => {
      const wait = () => idle(() => (isFree() ? done() : setTimeout(wait, 200)));
      wait();
    });
    if (!item.node.isConnected || item.pane || !messages) return;
    const still = compose(box(item));
    const drawn = still.querySelector('.messages');
    render(drawn, messages, item);
    show(item, still, version);
    const field = still.querySelector('.composer-form textarea');
    if (field.value) field.style.height = `${field.scrollHeight}px`;
    const seen = new Set(inView(drawn.parentNode, drawn.children));
    for (const row of [...drawn.children]) if (!seen.has(row)) row.remove();
  }
  function pump(lanes) {
    while (working < lanes && queue.length) {
      const item = queue.shift();
      item.preparing = item.version;
      working++;
      prepare(item)
        .catch(() => {}) // Offline, or deleted meanwhile: asked again at the next rest.
        .finally(() => {
          item.preparing = null;
          working--;
          pump(lanes);
        });
    }
  }

  return {
    capture,
    /** Items by distance: draws the missing or outdated pictures, frees the far ones. */
    keep(items, lanes) {
      for (const item of items.slice(MAX_STILLS)) {
        item.still?.remove();
        item.still = item.pictured = null;
      }
      queue = items
        .slice(0, MAX_STILLS)
        .filter(
          (item) =>
            !item.pane && !item.missing && item.pictured !== item.version && item.preparing !== item.version,
        );
      pump(lanes);
    },
  };
}
