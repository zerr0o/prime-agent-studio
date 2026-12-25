({ at, choice }) => {
  // Run in a page by another device that shows it. Only what is announced can be chosen.
  const [kept, written] = [Symbol.for('studio.list'), Symbol.for('studio.field')];
  const LISTS = 'select:not([multiple]),input:is([type=date],[type=time],[type=datetime-local],[type=month],[type=week],[type=color])';
  const TEXTS = ['text', 'password', 'email', 'url', 'tel', 'number', 'search'];
  const MODES = { numeric: 'number', decimal: 'number', tel: 'tel', email: 'email', url: 'url', search: 'search' };
  if (choice !== null) {
    const list = document[kept];
    if (!list?.isConnected || list.disabled) return null;
    const type = list.localName === 'select' ? HTMLSelectElement : HTMLInputElement;
    const own = list.ownerDocument.defaultView[type.name];
    const name = type === HTMLSelectElement ? 'selectedIndex' : 'value';
    // As a person does, not as a script: a site that watches its own value must see it.
    Object.getOwnPropertyDescriptor(own.prototype, name).set.call(list, name === 'value' ? choice : Number(choice));
    for (const event of ['input', 'change']) list.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
    return null;
  }
  let [x, y] = at || [0, 0];
  let [left, top] = [0, 0];
  let root = document;
  let node = null;
  for (;;) {
    const next = at ? root.elementFromPoint(x, y) : root.activeElement;
    if (!next || next === node) break;
    node = next;
    if (node.shadowRoot) root = node.shadowRoot;
    else if (node.localName === 'iframe' && node.contentDocument) {
      const box = node.getBoundingClientRect();
      const [dx, dy] = [box.left + node.clientLeft, box.top + node.clientTop];
      [x, y, left, top, root] = [x - dx, y - dy, left + dx, top + dy, node.contentDocument];
    }
  }
  const opaque = [...document.querySelectorAll('video')].some((video) => video.mediaKeys);
  const list = node?.closest?.(LISTS);
  if (at) document[kept] = list;
  const target = at ? list : node;
  const type = target?.localName === 'select' ? 'select' : target?.localName === 'textarea' || target?.isContentEditable ? 'text' : target?.type;
  if (!target || target.disabled || target.readOnly || !(at ? list && !(type === 'select' && list.size > 1) : TEXTS.includes(type) && target.localName !== 'button')) return { field: null, opaque };
  const box = target.getBoundingClientRect();
  const rect = [box.left + left, box.top + top, box.width, box.height].map(Math.round);
  if (!at) {
    // What was just written: the keyboard of the device corrects it, and erases it.
    const last = document[written];
    const { id } = last?.target === target ? last : (document[written] = { target, id: (last?.id || 0) + 1 });
    let before = '';
    if (target.isContentEditable) {
      const selection = target.getRootNode().getSelection?.() || target.ownerDocument.getSelection();
      const range = target.ownerDocument.createRange();
      range.selectNodeContents(target);
      if (selection.rangeCount && target.contains(selection.focusNode)) range.setEnd(selection.focusNode, selection.focusOffset);
      before = range.toString();
    } else before = target.value.slice(0, target.selectionStart ?? target.value.length);
    before = before.slice(-100);
    if (type === 'password') before = '•'.repeat(before.length);
    const shown = (type === 'text' && MODES[target.inputMode]) || type;
    return { field: { id, type: shown, multiline: target.localName !== 'input', rect, before }, opaque };
  }
  const { value, min, max, step } = list;
  if (type !== 'select') return { field: { type, rect, value, min, max, step }, opaque };
  const options = [...list.options].slice(0, 2000).map((option) => ({
    label: option.label.slice(0, 200),
    selected: option.selected,
    disabled: option.disabled || !!option.parentNode.disabled,
    ...(option.parentNode.localName === 'optgroup' && { group: option.parentNode.label.slice(0, 200) }),
  }));
  return { field: { type, rect, value: list.selectedIndex, options }, opaque };
}
