import { t as tr } from './i18n.js';

// One transient search per workspace. Never inspect another pane's DOM.
export function installConversationFind({ getTarget, older, messages, reveal }) {
  let current;
  const clear = () => globalThis.CSS?.highlights?.delete('conversation-find');
  function sync() {
    if (!current) return;
    const next = getTarget();
    if (next?.view !== current.view || next?.id !== current.id || next?.root !== current.root)
      current.close();
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (current && event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        current.quit();
        return;
      }
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'f' ||
        document.querySelector('dialog[open]')
      )
        return;
      sync();
      const target = getTarget();
      if (
        !target ||
        (!current &&
          event.target !== document.body &&
          !target.root.parentElement.contains(event.target) &&
          !event.target.closest?.('[data-dock-tab]'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (current) {
        current.input.select();
        return;
      }
      const { view, root } = target;
      const bar = document.createElement('div');
      bar.className = 'conversation-find';
      bar.role = 'search';
      const input = document.createElement('input');
      input.type = 'search';
      input.placeholder = tr('findChat.search');
      input.setAttribute('aria-label', input.placeholder);
      const status = document.createElement('output');
      bar.append(input, status);
      let revision = 0,
        timer,
        hits = [],
        position = 0;
      function close() {
        revision++;
        clearTimeout(timer);
        clear();
        bar.remove();
        current = null;
      }
      function button(symbol, label, fn) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = symbol;
        b.title = label;
        b.setAttribute('aria-label', label);
        b.onclick = fn;
        bar.append(b);
      }
      function quit() {
        close();
        if (event.target.isConnected) event.target.focus({ preventScroll: true });
      }
      function jump(delta) {
        clear();
        if (!hits.length) return;
        position = (position + delta + hits.length) % hits.length;
        status.textContent = `${position + 1}/${hits.length}`;
        const { id, n } = hits[position];
        const row = reveal(target, id);
        if (!row) return;
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let text = '',
          nodes = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement.closest('button, time, [hidden]')) continue;
          nodes.push([text.length, node]);
          text += node.data;
        }
        const term = input.value.trim().toLowerCase();
        let start = -1;
        for (let i = 0; i <= n; i++) {
          start = text.toLowerCase().indexOf(term, start < 0 ? 0 : start + term.length);
          if (start < 0) return;
        }
        const end = start + term.length;
        const [a, first] = nodes.findLast(([offset]) => offset <= start),
          [b, last] = nodes.findLast(([offset]) => offset < end);
        const range = new Range();
        range.setStart(first, start - a);
        range.setEnd(last, end - b);
        if (globalThis.Highlight) CSS.highlights.set('conversation-find', new Highlight(range));
        const box = range.getBoundingClientRect(),
          bounds = root.getBoundingClientRect();
        if (box.height) root.scrollTop += box.top - bounds.top - bounds.height / 2;
      }
      async function search(seq) {
        const term = input.value.trim().toLowerCase();
        if (!term) return;
        status.textContent = '…';
        while (seq === revision && (await older(view))) {
          if (seq !== revision) return;
        }
        if (seq !== revision) return;
        for (const m of messages(view)) {
          if (!m.id || typeof m.text !== 'string') continue;
          const source = m.text.toLowerCase();
          let n = 0;
          for (let i = source.indexOf(term); i >= 0; i = source.indexOf(term, i + term.length))
            hits.push({ id: m.id, n: n++ });
        }
        if (hits.length) jump(0);
        else status.textContent = '0/0';
      }
      input.oninput = () => {
        clear();
        clearTimeout(timer);
        hits = [];
        position = 0;
        status.textContent = '';
        const seq = ++revision;
        timer = setTimeout(() => search(seq), 160);
      };
      bar.onkeydown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          quit();
        } else if (e.key === 'Enter' && e.target === input) {
          e.preventDefault();
          jump(e.shiftKey ? -1 : 1);
        }
      };
      button('↑', tr('findChat.previous'), () => jump(-1));
      button('↓', tr('findChat.next'), () => jump(1));
      button('×', tr('ui.fermer'), quit);
      current = { ...target, input, close, quit };
      root.after(bar);
      input.focus();
    },
    true,
  );
  return sync;
}
