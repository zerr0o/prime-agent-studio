import { t as tr } from './i18n.js';
import { drawnScale } from './conversation-window.js';

// One transient search per workspace. Never inspect another pane's DOM.
export function installConversationFind({
  getTarget,
  approach,
  older,
  messages,
  reveal,
  icon,
  stringify,
  showReasoning,
}) {
  let current;
  const clear = () => globalThis.CSS?.highlights?.delete('conversation-find');
  function sync() {
    if (!current) return;
    const next = getTarget();
    if (next?.view !== current.view || next?.id !== current.id || next?.root !== current.root)
      current.close();
    else current.syncScopes();
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (current && event.key === 'Escape' && !document.querySelector('dialog:modal')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        current.quit();
        return;
      }
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'f'
      )
        return;
      openFind(event);
    },
    true,
  );
  function openFind(event, arrived = false) {
    if (document.querySelector('dialog:modal')) return;
    sync();
    // On the canvas, the conversation can be a picture or out of view: it comes first.
    if (!arrived && approach(() => openFind(event, true))) return event.preventDefault();
    const target = getTarget();
    if (!target) return;
    const previous = document.activeElement;
    event.preventDefault();
    event.stopPropagation();
    if (current) {
      current.input.select();
      return;
    }
    const include = { reasoning: false, python: false };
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
      b.append(symbol);
      b.title = label;
      b.setAttribute('aria-label', label);
      b.onclick = (event) => {
        fn();
        if (event.detail && input.isConnected) input.focus({ preventScroll: true });
      };
      bar.append(b);
      return b;
    }
    function toggle(key, glyph, label) {
      const b = button(icon(glyph), label, () => {
        include[key] = !include[key];
        b.setAttribute('aria-pressed', String(include[key]));
        input.oninput();
      });
      b.setAttribute('aria-pressed', String(include[key]));
      return b;
    }
    function quit() {
      close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    }
    function jump(delta) {
      clear();
      if (!hits.length) return;
      position = (position + delta + hits.length) % hits.length;
      status.textContent = `${position + 1}/${hits.length}`;
      const { id, n, section, toolIndex } = hits[position];
      const message = reveal(target, id, !!section);
      if (!message) return;
      let row = message.querySelector('.message-body') || message;
      if (section) {
        const block = section === 'thinking'
          ? message.querySelector('.thinking-block')
          : message.querySelectorAll(':scope > .tool-block')[toolIndex];
        if (!block) return;
        block.open = true;
        row = section === 'thinking'
          ? block.querySelector('.thinking-content')
          : block.querySelectorAll('.tool-content > pre')[section === 'output' ? 1 : 0];
        if (!row) return;
      }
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
      text = text.toLowerCase();
      let start = -1;
      for (let i = 0; i <= n; i++) {
        start = text.indexOf(term, start < 0 ? 0 : start + term.length);
        if (start < 0) return;
      }
      const end = start + term.length;
      const [a, first] = nodes.findLast(([offset]) => offset <= start),
        [b, last] = nodes.findLast(([offset]) => offset < end);
      const range = new Range();
      range.setStart(first, start - a);
      range.setEnd(last, end - b);
      if (globalThis.Highlight) CSS.highlights.set('conversation-find', new Highlight(range));
      if (section && row.scrollHeight > row.clientHeight)
        row.scrollTop +=
          (range.getBoundingClientRect().top - row.getBoundingClientRect().top) / drawnScale(row) - row.clientHeight / 2;
      const box = range.getBoundingClientRect(),
        bounds = root.getBoundingClientRect();
      if (box.height) root.scrollTop += (box.top - bounds.top - bounds.height / 2) / drawnScale(root);
    }
    async function search(seq) {
      const term = input.value.trim().toLowerCase();
      if (!term) return;
      status.textContent = '…';
      while (seq === revision && (await older(view))) {
        if (seq !== revision) return;
      }
      if (seq !== revision) return;
      function collect(id, value, section, toolIndex) {
        if (typeof value !== 'string' || !value) return;
        const source = value.toLowerCase();
        let n = 0;
        for (let i = source.indexOf(term); i >= 0; i = source.indexOf(term, i + term.length))
          hits.push({ id, n: n++, section, toolIndex });
      }
      const allowScopes = showReasoning();
      for (const m of messages(view)) {
        if (!m.id) continue;
        if (allowScopes && include.reasoning) collect(m.id, m.thinking, 'thinking');
        if (allowScopes && include.python) m.tools?.forEach((tool, i) => {
          if (tool.name !== 'ipython' && tool.name !== 'python') return;
          collect(m.id, stringify(tool.args), 'input', i);
          collect(m.id, stringify(tool.result), tool.args == null ? 'input' : 'output', i);
        });
        collect(m.id, m.text);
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
    const scopes = [
      toggle('reasoning', 'brain', tr('findChat.reasoning')),
      toggle('python', 'terminal', tr('findChat.python')),
    ];
    function syncScopes() {
      const hidden = !showReasoning();
      if (scopes[0].hidden === hidden) return;
      for (const button of scopes) {
        button.hidden = hidden;
        button.setAttribute('aria-pressed', 'false');
      }
      if (include.reasoning || include.python) {
        include.reasoning = include.python = false;
        input.oninput();
      }
    }
    syncScopes();
    button('×', tr('ui.fermer'), quit);
    current = { ...target, input, close, quit, syncScopes };
    root.after(bar);
    input.focus();
  }
  return sync;
}
