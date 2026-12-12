// Preserve the closest occurrence when closing a Markdown delimiter changes
// the text offsets around a selection. Retain the original drag direction.
export function remapSelection({ a, f, text }, newText) {
  const start = Math.min(a, f);
  if (text) {
    const before = newText.lastIndexOf(text, start);
    const after = newText.indexOf(text, start);
    const pos = before < 0 || (after >= 0 && after - start < start - before) ? after : before;
    if (pos >= 0) return a <= f ? { anchor: pos, focus: pos + text.length } : { anchor: pos + text.length, focus: pos };
  }
  return { anchor: Math.min(a, newText.length), focus: Math.min(f, newText.length) };
}
function nodeAt(root, offset) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let acc = 0, node;
  while ((node = walker.nextNode())) {
    const len = node.data.length;
    if (acc + len >= offset) return { node, offset: offset - acc };
    acc += len;
  }
  return null;
}
export function updateMarkdown(current, rendered) {
  if (!current || !rendered || current === rendered) return current;
  const doc = current.ownerDocument;
  const sel = window.getSelection();
  let saved = null;
  if (sel.rangeCount && current.contains(sel.anchorNode) && current.contains(sel.focusNode)) {
    const ra = doc.createRange();
    ra.selectNodeContents(current);
    ra.setEnd(sel.anchorNode, sel.anchorOffset);
    const rf = doc.createRange();
    rf.selectNodeContents(current);
    rf.setEnd(sel.focusNode, sel.focusOffset);
    saved = { a: ra.toString().length, f: rf.toString().length, text: sel.toString() };
  }
  const freshKids = [...rendered.childNodes];
  for (let i = 0; i < freshKids.length; i += 1) {
    const fresh = freshKids[i];
    const old = current.childNodes[i];
    if (!old) { current.appendChild(fresh); continue; }
    if (old.isEqualNode(fresh)) continue;
    if (old.tagName === 'P' && fresh.tagName === 'P'
      && old.childNodes.length === 1 && fresh.childNodes.length === 1
      && old.firstChild.nodeType === 3 && fresh.firstChild.nodeType === 3
      && fresh.firstChild.data.startsWith(old.firstChild.data)) {
      old.firstChild.appendData(fresh.firstChild.data.slice(old.firstChild.data.length));
      continue;
    }
    if (old.tagName === 'PRE' && fresh.tagName === 'PRE') {
      const oc = old.querySelector('code'), fc = fresh.querySelector('code');
      if (oc && fc && old.dataset.hlLanguage === fresh.dataset.hlLanguage) {
        const ot = oc.textContent, nt = fc.textContent;
        if (ot === nt) continue;
        if (nt.startsWith(ot)) {
          const sl = old.scrollLeft, st = old.scrollTop;
          if (oc.childNodes.length === 1 && oc.firstChild.nodeType === 3) oc.firstChild.appendData(nt.slice(ot.length));
          else oc.textContent = nt;
          old.scrollLeft = sl;
          old.scrollTop = st;
          continue;
        }
      }
    }
    current.replaceChild(fresh, old);
  }
  while (current.childNodes.length > freshKids.length) current.lastChild.remove();
  if (saved && !(sel.rangeCount && current.contains(sel.anchorNode) && sel.toString() === saved.text)) {
    const mapped = remapSelection(saved, current.textContent);
    const aPos = nodeAt(current, mapped.anchor), fPos = nodeAt(current, mapped.focus);
    if (aPos && fPos) sel.setBaseAndExtent(aPos.node, aPos.offset, fPos.node, fPos.offset);
  }
  return current;
}
