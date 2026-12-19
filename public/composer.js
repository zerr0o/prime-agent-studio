import { t as tr, bindText, bindAttribute, translateKnown } from './i18n.js';
import { isFileReference } from './file-links.js';
// Called by both the preview and the attachment snapshot at send time, so
// language and image capability always match the destination conversation.
export function elementCardText(card, sendsImage) {
  const label = card.name ? `${card.role} « ${card.name} »` : card.role;
  const parts = [card.fallback ? `${tr('browser.element')} ${card.ref}` : `${tr('browser.element')} : ${label}`];
  if (card.fallback) parts.push(label);
  else {
    parts.push(`${card.width}×${card.height} px`);
    if (card.partial) parts.push(tr('browser.elementPartial'));
    if (card.styles) {
      const s = card.styles;
      parts.push(tr('browser.elementStyles', { bg:s.backgroundColor, fg:s.color,
        font:[s.fontWeight,s.fontSize,s.fontFamily].filter(Boolean).join(' '), radius:s.borderRadius }));
    }
    if (card.locator) parts.push(tr('browser.elementLocator', { hint:card.locator }));
    if (card.title) parts.push(card.title);
  }
  if (card.url) parts.push(card.url);
  if (!card.fallback && card.ref) parts.push(tr('browser.elementRef', { ref:card.ref }));
  return [tr('browser.elementWarning'), `[${parts.join(' · ')}]`, card.protected ? '' : card.text,
    card.protected ? tr('browser.elementProtected') : !card.fallback && !sendsImage ? tr('browser.elementTextOnly') : '']
    .filter(Boolean).join('\n');
}

// Capsule text of a gallery item (public/media-panel.js), for insertion at the
// composer caret. The capsule is ordinary text in the textarea: the draft, the
// send payload, undo, copy and selection all stay native, and the visible pill
// is painted by the mirror layer below from the same characters.
// Three forms, by decreasing usefulness for the agent that receives them:
//  - a project reference becomes a code span, the exact form
//    public/file-links.js turns back into a clickable file link, and a path
//    Prime Agent can open as is. An item coming from another project (media
//    panel pinned to another conversation) would resolve nowhere as a relative
//    path, so the capsule carries the absolute path instead.
//  - a web item (remote URL, no project path and no cwd) becomes the URL
//    itself, inside the bracketed reference form, so it stays one token.
//  - an attachment has no file on disk and no public URL: it becomes a
//    bracketed mention, never a code span, because a link to a file nobody can
//    open is worse than no link at all.
const REFERENCE_LABEL = (name) => `[${tr('ui.fichier_joint')} : ${name}]`;
// One line, always: a capsule lives inside a sentence the user keeps editing.
const oneLine = (value) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const trimSeparator = (value) => value.replace(/[\\/]+$/, '');
// Studio's own routes are reachable by this browser only: never a reference.
const webUrl = (value) => (/^https?:\/\/[^\s]+$/i.test(value) && !/^https?:\/\/[^/]+\/api\//i.test(value) ? value : '');
export function mediaReferenceText(item, { cwd = '' } = {}) {
  if (!item || typeof item !== 'object') return '';
  const path = oneLine(item.path);
  if (path) {
    const source = oneLine(item.cwd);
    const rooted = /^(?:[a-z]:[\\/]|[\\/]|file:)/i.test(path);
    const elsewhere = source && oneLine(cwd) && trimSeparator(source) !== trimSeparator(oneLine(cwd));
    const separator = source.includes('\\') ? '\\' : '/';
    const full =
      !rooted && elsewhere
        ? `${trimSeparator(source)}${separator}${path.replace(/^[\\/]+/, '').replace(/[\\/]+/g, separator)}`
        : path;
    // A backtick inside the path would break the span; the bare path stays
    // readable and usable, it simply is not painted as one capsule.
    return full.includes('`') ? full : `\`${full}\``;
  }
  const link = [item.url, item.downloadUrl, item.href].map((value) => webUrl(oneLine(value))).find(Boolean);
  if (link) return `[${link}]`;
  const name = oneLine(item.name || item.downloadName);
  return name ? REFERENCE_LABEL(name) : '';
}

// Reference tokens the composer paints as capsules, in document order. Same
// three forms the insertion produces, so a draft reloaded from storage, a
// reference typed by hand and a browser element token restored as text all look
// alike: a code span that names a file (public/file-links.js parity, so the
// composer promises a capsule only where the transcript makes a link), a
// bracketed reference token (never a Markdown link, which needs a following
// parenthesis) and a bare web link.
const CAPSULE_TOKEN = /`[^`\n]+`|\[[^[\]\n]+\](?!\()|https?:\/\/[^\s<>"'`\]]+/g;
export function capsuleRanges(text) {
  const value = String(text || '');
  const ranges = [];
  for (const match of value.matchAll(CAPSULE_TOKEN)) {
    const token = match[0];
    if (token.startsWith('`') && !isFileReference(token.slice(1, -1).trim())) continue;
    ranges.push({ start: match.index, end: match.index + token.length });
  }
  return ranges;
}

// Visible capsules without a second text model: a mirror layer repeats the
// exact characters of the textarea, transparently, and paints a pill behind the
// reference tokens. The textarea keeps its own value, its native caret, its
// native selection and its native undo stack; the layer is out of flow,
// inert to events and absent while no reference is present, so the composer
// gains no box, no scrollbar and no layout change.
const MIRROR_STYLES = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'lineHeight', 'letterSpacing',
  'wordSpacing', 'textIndent', 'textTransform', 'textAlign', 'whiteSpace', 'overflowWrap', 'wordBreak',
  'tabSize', 'direction', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
];
function createMirror(textarea) {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null;
  const layer = document.createElement('div');
  layer.className = 'composer-mirror';
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  const inner = document.createElement('div');
  layer.append(inner);
  try {
    textarea.before(layer);
  } catch {
    return null;
  }
  let painted = null;
  // Absolute box over the textarea, measured instead of assumed: the layer
  // follows every pane width, responsive font size and composer height without
  // a second copy of the composer CSS. The containing block is the parent of
  // the textarea itself, so no ancestor scroll can ever drift the pills away
  // from the characters; the composer provides it, or the layer asks for it.
  function place() {
    if (textarea.parentElement && textarea.parentElement !== layer.parentElement)
      try {
        textarea.before(layer);
      } catch {}
    const host = layer.parentElement;
    if (!host || !textarea.clientWidth) return false;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    layer.style.left = `${textarea.offsetLeft + textarea.clientLeft}px`;
    layer.style.top = `${textarea.offsetTop + textarea.clientTop}px`;
    layer.style.width = `${textarea.clientWidth}px`;
    layer.style.height = `${textarea.clientHeight}px`;
    return true;
  }
  function paint(text, ranges) {
    const parts = [];
    let cursor = 0;
    for (const { start, end } of ranges) {
      if (start > cursor) parts.push(document.createTextNode(text.slice(cursor, start)));
      const capsule = document.createElement('span');
      capsule.className = 'composer-capsule';
      capsule.textContent = text.slice(start, end);
      parts.push(capsule);
      cursor = end;
    }
    // The trailing newline of a textarea keeps a last, empty line: mirror it so
    // a capsule above it never drifts.
    parts.push(document.createTextNode(`${text.slice(cursor)}\n`));
    inner.replaceChildren(...parts);
  }
  return {
    root: layer,
    sync() {
      const text = String(textarea.value || '');
      const ranges = capsuleRanges(text);
      if (!ranges.length) {
        layer.hidden = true;
        painted = null;
        return;
      }
      const style = getComputedStyle(textarea);
      for (const property of MIRROR_STYLES) inner.style[property] = style[property];
      inner.style.transform = `translateY(${-textarea.scrollTop}px)`;
      if (painted !== text) {
        paint(text, ranges);
        painted = text;
      }
      layer.hidden = !place();
    },
    scrolled() {
      if (!layer.hidden) inner.style.transform = `translateY(${-textarea.scrollTop}px)`;
    },
    destroy() {
      try {
        layer.remove();
      } catch {}
    },
  };
}

// The textarea edits ordinary arguments. Selected commands are separate,
// removable tokens; serialization remains plain text for drafts and Prime Agent.
// Several skill chips can stack (multi-skill). Other sources stay single.
//
// Scoping: all chip state lives in a composer scope bound to one textarea.
// The module default scope lazily binds `#composer` (classic host + primary
// view), so the bare exports keep working unchanged. Extra conversation panes
// create their own scope via createComposer(() => textarea) — separate chips,
// separate tokens, zero shared state, zero duplicate IDs (scoped chips omit
// id attributes; tests address panes via data-cvw roles).
function createComposerScope(getTextarea) {
  let commands = [];
  let wrap, chip, label, remove;
  let extraChips = [];
  let selectedAll = false;
  let mirror = null;
  const input = () => getTextarea();
  const prefix = () => commands.map((entry) => `${entry.token || '/' + entry.name} `).join('');
  const display = (entry) => entry.token ? entry.name : `/${entry.name}`;
  const removeLabel = (entry) => entry.token ? tr('browser.remove', { ref: entry.name.split(' · ')[0] }) : tr('ui.retirer_la_commande', { value1: entry.name });
  const composerCommand = () => commands.find(entry => !entry.token) || null;
  const composerText = () => prefix() + (input()?.value || '');

  function render() {
    const textarea = input();
    // Capsules repaint on every text change, whatever caused it: typing, a
    // restored draft, a removed chip or an inserted reference.
    if (textarea && mirror) mirror.sync();
    if (!chip || !textarea) return;
    const active = commands[0] || null;
    chip.hidden = !active;
    if (wrap) wrap.hidden = commands.length === 0;
    textarea.closest('.composer-input-row')?.classList.toggle('has-command-chip', commands.length > 0);
    if (active) {
      chip.dataset.kind =
        active.token ? 'browser' : active.source === 'skill' ? 'skill' : active.source === 'prompt' ? 'prompt' : 'command';
      bindText(label, () => display(active));
      bindAttribute(
        chip,
        'title',
        () => `${label.textContent} · ${translateKnown(active.description) || ''}`,
      );
      bindAttribute(remove, 'aria-label', () => removeLabel(active));
      if (label.id) textarea.setAttribute('aria-describedby', label.id);
      else textarea.removeAttribute('aria-describedby');
    } else textarea.removeAttribute('aria-describedby');
    chip.classList.toggle('is-selected', selectedAll);
    for (const extra of extraChips) extra.node.classList.toggle('is-selected', selectedAll);
  }

  function syncExtras() {
    if (!wrap) return;
    for (const extra of extraChips) extra.node.remove();
    extraChips = [];
    commands.slice(1).forEach((entry, index) => {
      const node = document.createElement('span');
      node.className = 'composer-command composer-command-extra';
      node.dataset.kind =
        entry.token ? 'browser' : entry.source === 'skill' ? 'skill' : entry.source === 'prompt' ? 'prompt' : 'command';
      const name = document.createElement('span');
      name.className = 'composer-command-label';
      bindText(name, () => display(entry));
      const del = document.createElement('button');
      del.type = 'button';
      bindText(del, () => '×');
      bindAttribute(del, 'aria-label', () => removeLabel(entry));
      bindAttribute(node, 'title', () => `${display(entry)} · ${translateKnown(entry.description) || ''}`);
      del.onclick = () => clearAt(index + 1);
      node.append(name, del);
      wrap.append(node);
      extraChips.push({ node, remove: del });
    });
  }

  function clearAt(index) {
    const textarea = input();
    if (!textarea || !commands[index] || textarea.disabled) return;
    commands.splice(index, 1);
    selectedAll = false;
    syncExtras();
    render();
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function setComposerText(text, { retainCommand = true } = {}) {
    const textarea = input();
    if (!textarea) return;
    text = String(text || '');
    if (commands.length && retainCommand && text.startsWith(prefix()))
      textarea.value = text.slice(prefix().length);
    else {
      commands = [];
      textarea.value = text;
      syncExtras();
    }
    selectedAll = false;
    render();
  }

  // Inline insertion at the retained caret. The existing draft is never
  // replaced: the capsule is spliced in, separated by exactly one space, so a
  // selection the user forgot, and every character already typed, survive. The
  // bubbling input event is what makes the host save the draft of THIS pane and
  // resize THIS textarea, so a reference can never land in another
  // conversation's draft.
  function insertText(value, { focus = true } = {}) {
    const textarea = input();
    const capsule = oneLine(value);
    if (!textarea || !capsule || textarea.disabled || textarea.readOnly) return false;
    const current = String(textarea.value || '');
    // The retained caret: a textarea keeps its selection when the focus leaves
    // for a panel tile, and assigning `value` (a restored draft) leaves it at
    // the end of the text. So the field itself always knows where the user was,
    // and nothing has to be mirrored or remembered here.
    const live = textarea.selectionStart;
    const at = Number.isInteger(live) ? Math.min(Math.max(live, 0), current.length) : current.length;
    const before = current.slice(0, at),
      after = current.slice(at);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const tail = /^\s/.test(after) ? '' : ' ';
    textarea.value = before + lead + capsule + tail + after;
    // Writing `value` collapses the caret to the end of the field: restoring it
    // after the capsule is what keeps the following words reachable.
    const end = before.length + lead.length + capsule.length + tail.length;
    selectedAll = false;
    render();
    if (focus)
      try {
        textarea.focus({ preventScroll: true });
      } catch {}
    try {
      textarea.setSelectionRange(end, end);
    } catch {}
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  // One options bag: `cwd` picks the most useful reference for the conversation
  // that receives it, `focus` says whether the composer takes the focus back.
  function insertReference(item, options) {
    return insertText(mediaReferenceText(item, options), options);
  }

  function selectComposerCommand(value, args = '') {
    const textarea = input();
    if (!textarea) return;
    if (value.source === 'browser' && value.token) {
      if (!commands.some(item => item.token === value.token)) commands.push(value);
      selectedAll = false; syncExtras(); render();
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const entry = { name: value.name, source: value.source, description: value.description };
    const allSkills = commands.length === 0 || commands.every((item) => item.source === 'skill');
    if (entry.source === 'skill' && allSkills) {
      if (!commands.some((item) => item.name === entry.name)) commands.push(entry);
      textarea.value = args;
    } else {
      commands = [entry];
      textarea.value = args;
    }
    selectedAll = false;
    syncExtras();
    render();
  }

  function createChip({ withIds = false } = {}) {
    const textarea = input();
    const noopChip = { update() {}, destroy() {}, root: null };
    if (!textarea) return noopChip;
    const bound = [];
    const listen = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      bound.push([target, type, fn, opts]);
    };
    wrap = document.createElement('span');
    if (withIds) wrap.id = 'composer-commands';
    wrap.className = 'composer-commands';
    wrap.hidden = true;
    chip = document.createElement('span');
    if (withIds) chip.id = 'composer-command';
    chip.className = 'composer-command';
    chip.hidden = true;
    label = document.createElement('span');
    if (withIds) label.id = 'composer-command-label';
    label.className = 'composer-command-label';
    remove = document.createElement('button');
    if (withIds) remove.id = 'remove-command';
    remove.type = 'button';
    bindText(remove, () => '×');
    chip.append(label, remove);
    wrap.append(chip);
    textarea.before(wrap);
    const changed = () => textarea.dispatchEvent(new Event('input', { bubbles: true }));
    function clear() {
      if (!commands.length || textarea.disabled) return;
      // Backspace at the textarea start removes the last stacked chip.
      commands.pop();
      selectedAll = false;
      syncExtras();
      render();
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(0, 0);
      changed();
    }
    function clearFirst() {
      if (!commands.length || textarea.disabled) return;
      commands.shift();
      selectedAll = false;
      // After removing the first chip, the next chip keeps the stable ids.
      syncExtras();
      render();
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(0, 0);
      changed();
    }
    remove.onclick = clearFirst;
    remove.onkeydown = (event) => {
      if (['Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault();
        clearFirst();
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        textarea.focus();
        textarea.setSelectionRange(0, 0);
      }
    };
    function atStart() {
      return commands.length > 0 && !textarea.selectionStart && !textarea.selectionEnd;
    }
    const onKeydown = (event) => {
      if (!commands.length || event.isComposing || textarea.disabled) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        selectedAll = true;
        textarea.select();
        render();
      } else if (event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && atStart()) {
        event.preventDefault();
        clear();
      } else if (event.key === 'ArrowLeft' && !event.shiftKey && atStart()) {
        event.preventDefault();
        remove.focus();
      } else if (
        !['Control', 'Meta', 'Shift', 'c', 'x'].includes(event.key) &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        // beforeinput performs replacement of a select-all, including the chip.
        if (event.key.startsWith('Arrow') || event.key === 'Escape') {
          selectedAll = false;
          render();
        }
      }
    };
    listen(textarea, 'keydown', onKeydown, true);
    const onBeforeInput = (event) => {
      if (!commands.length || textarea.disabled) return;
      if (selectedAll && textarea.selectionStart === 0 && textarea.selectionEnd === textarea.value.length) {
        commands = [];
        selectedAll = false;
        syncExtras();
        render();
      } else if (event.inputType === 'deleteContentBackward' && atStart()) {
        event.preventDefault();
        clear();
      }
    };
    listen(textarea, 'beforeinput', onBeforeInput);
    const onCopyCut = (event) => {
      if (
        !commands.length ||
        !selectedAll ||
        textarea.selectionStart !== 0 ||
        textarea.selectionEnd !== textarea.value.length ||
        !event.clipboardData
      )
        return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', composerText());
      if (event.type === 'cut' && !textarea.disabled) {
        setComposerText('');
        changed();
      }
    };
    for (const type of ['copy', 'cut']) listen(textarea, type, onCopyCut);
    const onPointerDown = () => {
      selectedAll = false;
      render();
    };
    const onInput = () => {
      selectedAll = false;
      render();
    };
    listen(textarea, 'pointerdown', onPointerDown);
    listen(textarea, 'input', onInput);
    mirror ||= createMirror(textarea);
    listen(textarea, 'scroll', () => mirror?.scrolled(), { passive: true });
    // A pane resize or a composer growth moves the characters without any text
    // change: the pills follow the box, never a stale measurement.
    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => mirror?.sync());
      try {
        observer.observe(textarea);
      } catch {}
    }
    syncExtras();
    render();
    return {
      update() {
        remove.disabled = textarea.disabled;
        for (const extra of extraChips) extra.remove.disabled = textarea.disabled;
      },
      destroy() {
        for (const [target, type, fn, opts] of bound.splice(0)) {
          try {
            target.removeEventListener(type, fn, opts);
          } catch {}
        }
        try {
          observer?.disconnect();
        } catch {}
        mirror?.destroy();
        mirror = null;
        try {
          wrap?.remove();
        } catch {}
        for (const extra of extraChips) {
          try {
            extra.node.remove();
          } catch {}
        }
        extraChips = [];
      },
      root: wrap,
    };
  }

  return {
    composerCommand,
    composerText,
    setComposerText,
    selectComposerCommand,
    insertText,
    insertReference,
    createChip,
  };
}

const defaultScope = createComposerScope(() =>
  typeof document === 'undefined' ? null : document.getElementById('composer'),
);

export const composerCommand = () => defaultScope.composerCommand();
export const composerText = () => defaultScope.composerText();
export function setComposerText(text, opts) {
  defaultScope.setComposerText(text, opts);
}
export function selectComposerCommand(value, args) {
  defaultScope.selectComposerCommand(value, args);
}
// Media panel reference for the classic host composer. Returns false when the
// field cannot take it (absent, read-only while sending, disabled) or when the
// item carries nothing a reader could use.
export function insertComposerReference(item, options) {
  return defaultScope.insertReference(item, options);
}
export function createCommandChip() {
  return defaultScope.createChip({ withIds: true });
}
export function createComposer(getTextarea) {
  return createComposerScope(getTextarea);
}
// While a message is handed to the server, its text stays visible but read-only:
// what the user sees is exactly what was sent, and no edit can be lost or
// duplicated. Acceptance empties the field; a failure makes it editable again.
export function setComposerSending(form, textarea, sending) {
  if (!form || !textarea) return;
  form.classList.toggle('is-sending', sending);
  if (sending) form.setAttribute('aria-busy', 'true');
  else form.removeAttribute('aria-busy');
  textarea.readOnly = sending;
}
