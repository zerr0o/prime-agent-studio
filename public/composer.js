import { t as tr, bindText, bindAttribute, translateKnown } from './i18n.js';
import { isFileReference } from './file-links.js';
import { COMMAND_ALIASES, immediateCommands } from './command-definitions.js';
import { commandAtCaret, skillTokens } from './skill-tokens.js';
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

// Slash mentions are ordinary text: `/skill:name` anywhere, and the command that
// opens the message. Always matches; [1] is the command, [0] ends where the rest starts.
const LEADING_COMMAND = /^\s*(?:\/(?!skill:)([^\s/]+)(?!\S)\s*)?/;
// Every mention that opens the message, up to its first ordinary word.
export const leadingMentions = (text) => text.match(/^\s*(?:\/[^\s/]+(?!\S)\s*)*/)[0];
// Without a catalog, only the shortcuts of Studio itself are known.
export const findCommand = (name, commands) =>
  (commands || immediateCommands).find(
    (command) => command.name === (Object.hasOwn(COMMAND_ALIASES, name) ? COMMAND_ALIASES[name] : name),
  );
// Skills are read after other skills, a prompt template and /goal. The other
// commands take plain arguments (lib/commands.mjs, hasNativeLeadingCommand).
export function acceptsSkills(text, commands) {
  const command = findCommand(text.match(LEADING_COMMAND)[1], commands);
  return !['native', 'studio'].includes(command?.source) || command.name === 'goal';
}

// Tokens the composer paints as capsules, in document order. Slash mentions
// carry the `kind` that colors them and must exist in the catalog; until it is
// loaded, the grammar is enough for skills. References have the same three
// forms the insertion produces, so a draft reloaded from storage, a
// reference typed by hand and a browser element token restored as text all look
// alike: a code span that names a file (public/file-links.js parity, so the
// composer promises a capsule only where the transcript makes a link), a
// bracketed reference token (never a Markdown link, which needs a following
// parenthesis) and a bare web link.
const CAPSULE_TOKEN = /`[^`\n]+`|\[[^[\]\n]+\](?!\()|https?:\/\/[^\s<>"'`\]]+/g;
export function capsuleRanges(text, commands) {
  const value = String(text || '');
  const ranges = [];
  const name = value.match(LEADING_COMMAND)[1];
  const command = findCommand(name, commands);
  if (command?.supported) {
    const start = value.indexOf('/');
    ranges.push({ start, end: start + 1 + name.length, kind: command.source });
  }
  if (acceptsSkills(value, commands))
    for (const { name, start, end } of skillTokens(value))
      if (!commands || findCommand(`skill:${name}`, commands)?.supported) ranges.push({ start, end, kind: 'skill' });
  const mentions = [...ranges];
  for (const match of value.matchAll(CAPSULE_TOKEN)) {
    const token = match[0];
    // A quoted skill name documents the skill; it is neither a file nor a call.
    if (token.startsWith('`') && (!isFileReference(token.slice(1, -1).trim()) || /^`\s*\/skill:/.test(token))) continue;
    const start = match.index, end = start + token.length;
    if (!mentions.some((mention) => mention.start < end && start < mention.end)) ranges.push({ start, end });
  }
  return ranges.sort((a, b) => a.start - b.start);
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
    for (const { start, end, kind } of ranges) {
      if (start > cursor) parts.push(document.createTextNode(text.slice(cursor, start)));
      const capsule = document.createElement('span');
      capsule.className = 'composer-capsule';
      if (kind) capsule.dataset.kind = kind;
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
    sync(commands) {
      const text = String(textarea.value || '');
      const ranges = capsuleRanges(text, commands);
      if (!ranges.length) {
        layer.hidden = true;
        painted = null;
        return;
      }
      const style = getComputedStyle(textarea);
      for (const property of MIRROR_STYLES) inner.style[property] = style[property];
      inner.style.transform = `translateY(${-textarea.scrollTop}px)`;
      const next = `${ranges.map(({ start, kind }) => start + (kind || ''))}\n${text}`;
      if (painted !== next) {
        paint(text, ranges);
        painted = next;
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

// The textarea holds the whole message as plain text, commands and skills
// included. Only browser elements are separate, removable chips on their own row.
//
// Scoping: all chip state lives in a composer scope bound to one textarea.
// The module default scope lazily binds `#composer` (classic host + primary
// view), so the bare exports keep working unchanged. Extra conversation panes
// create their own scope via createComposer(() => textarea) — separate chips,
// separate tokens, zero shared state, zero duplicate IDs (scoped chips omit
// id attributes; tests address panes via data-cvw roles).
function createComposerScope(getTextarea) {
  let elements = [];
  let wrap = null;
  let mirror = null;
  let commands = null; // Catalog of the project, once loaded.
  const input = () => getTextarea();
  const paint = () => mirror?.sync(commands);
  const changed = () => input().dispatchEvent(new Event('input', { bubbles: true }));
  // Browser elements follow the mentions, so a command still opens the message.
  function composerText() {
    const value = input()?.value || '';
    if (!elements.length) return value;
    const lead = leadingMentions(value);
    const tokens = elements.map((entry) => `${entry.token} `).join('');
    return `${lead.trim() && `${lead.trim()} `}${tokens}${value.slice(lead.length)}`;
  }

  function renderChips() {
    if (!wrap) return;
    wrap.hidden = !elements.length;
    wrap.parentElement.classList.toggle('has-command-chip', elements.length > 0);
    wrap.replaceChildren(
      ...elements.map((entry, index) => {
        const chip = document.createElement('span');
        chip.className = 'composer-command';
        bindAttribute(chip, 'title', () => `${entry.name} · ${translateKnown(entry.description) || ''}`);
        const label = document.createElement('span');
        label.className = 'composer-command-label';
        bindText(label, () => entry.name);
        const remove = document.createElement('button');
        remove.type = 'button';
        bindText(remove, () => '×');
        bindAttribute(remove, 'aria-label', () => tr('browser.remove', { ref: entry.name.split(' · ')[0] }));
        remove.onclick = () => removeElement(index);
        remove.onkeydown = (event) => {
          if (['Backspace', 'Delete'].includes(event.key)) {
            event.preventDefault();
            removeElement(index);
          }
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            input().focus();
            input().setSelectionRange(0, 0);
          }
        };
        chip.append(label, remove);
        return chip;
      }),
    );
  }

  function removeElement(index) {
    const textarea = input();
    if (textarea.disabled) return;
    elements.splice(index, 1);
    renderChips();
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(0, 0);
    changed();
  }

  function setComposerText(text) {
    const textarea = input();
    if (!textarea) return;
    elements = [];
    textarea.value = String(text || '');
    renderChips();
    paint();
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
    let at = Number.isInteger(live) ? Math.min(Math.max(live, 0), current.length) : current.length;
    // Never before the command, which must open the message, nor inside a skill.
    const [lead, command] = current.match(LEADING_COMMAND);
    if (command) at = Math.max(at, lead.length);
    at = skillTokens(current).find(({ start, end }) => start < at && at < end)?.end ?? at;
    const before = current.slice(0, at),
      after = current.slice(at);
    const added =
      (/[^\s([{]$/.test(before) ? ' ' : '') + capsule + (/^(?:[^\S\n]|[),.;!?\]}])/.test(after) ? '' : ' ');
    textarea.value = before + added + after;
    // Writing `value` collapses the caret to the end of the field: restoring it
    // after the capsule and its space keeps the following words reachable.
    const end = at + added.length + (/^[^\S\n]/.test(after) ? 1 : 0);
    paint();
    if (focus)
      try {
        textarea.focus({ preventScroll: true });
      } catch {}
    try {
      textarea.setSelectionRange(end, end);
    } catch {}
    changed();
    return true;
  }

  // One options bag: `cwd` picks the most useful reference for the conversation
  // that receives it, `focus` says whether the composer takes the focus back.
  function insertReference(item, options) {
    return insertText(mediaReferenceText(item, options), options);
  }

  // Name of the command that opens the text, or ''. A skill is not one.
  const leadingCommand = () => (input()?.value || '').match(LEADING_COMMAND)[1] || '';
  // Puts `/name ` first in place of the current command, or removes it ('').
  // The rest of the text and the caret inside it do not move. An unknown word
  // (a path such as /tmp) is text, never a command to replace.
  function setLeadingCommand(name) {
    const textarea = input();
    if (!textarea || textarea.disabled || textarea.readOnly) return false;
    const { value, selectionStart, selectionEnd } = textarea;
    const [opening, current] = value.match(LEADING_COMMAND);
    const replaced = !name || !current || current === 'goal' || findCommand(current, commands);
    const cut = replaced ? opening.length : 0;
    const lead = name ? `/${name} ` : '';
    const moved = (at) => Math.max(0, at - cut) + lead.length;
    textarea.value = lead + value.slice(cut);
    paint();
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(moved(selectionStart), moved(selectionEnd));
    changed();
    return true;
  }

  // A browser element becomes a chip, a skill lands at the caret, any other
  // command opens the message. `word` is the `/word` the slash menu completes;
  // from a dialog, only an unfinished one gives way.
  function selectComposerCommand(value, word) {
    const textarea = input();
    if (!textarea) return;
    if (value.token) {
      if (!elements.some((item) => item.token === value.token)) elements.push(value);
      renderChips();
      return changed();
    }
    if (textarea.disabled || textarea.readOnly) return;
    const text = textarea.value,
      caret = textarea.selectionStart;
    if (!word) {
      word = commandAtCaret(text, caret, textarea.selectionEnd);
      if (capsuleRanges(text, commands).some(({ kind, end }) => kind && end === word?.end)) word = null;
      // Picking the skill beside the caret again adds nothing.
      const twin = ({ start, end }) =>
        text.slice(start + 1, end) === value.name && !text.slice(Math.min(end, caret), Math.max(start, caret)).trim();
      if (!word && skillTokens(text).some(twin)) return textarea.focus({ preventScroll: true });
    }
    if (word) {
      textarea.value = text.slice(0, word.start) + text.slice(word.end);
      textarea.setSelectionRange(word.start, word.start);
    }
    if (value.source === 'skill') insertText(`/${value.name}`);
    else setLeadingCommand(value.name);
  }

  function createChip({ withIds = false } = {}) {
    const textarea = input();
    if (!textarea) return { update() {}, destroy() {}, root: null };
    const listeners = new AbortController();
    const listen = (type, fn, options) =>
      textarea.addEventListener(type, fn, { ...options, signal: listeners.signal });
    wrap = document.createElement('span');
    wrap.className = 'composer-commands';
    if (withIds) {
      wrap.id = 'composer-commands';
      textarea.setAttribute('aria-describedby', wrap.id);
    }
    textarea.before(wrap);
    // Backspace right after a mention selects it whole and lets the browser
    // delete it, so Ctrl+Z restores it in one step. At the very start, it removes
    // the last chip. Virtual keyboards only send beforeinput.
    const onErase = (event) => {
      const at = textarea.selectionStart;
      if (event.isComposing || textarea.readOnly || at !== textarea.selectionEnd) return;
      if (event.type === 'keydown' && (event.ctrlKey || event.metaKey || event.altKey)) return;
      if (event.key === 'ArrowLeft' && !event.shiftKey && !at && elements.length) {
        event.preventDefault();
        wrap.querySelector('button').focus();
      }
      if (event.key !== 'Backspace' && event.inputType !== 'deleteContentBackward') return;
      if (!at && elements.length) {
        event.preventDefault();
        return removeElement(elements.length - 1);
      }
      const mention = capsuleRanges(textarea.value, commands).find(({ kind, end }) => kind && end === at);
      if (mention) textarea.setSelectionRange(mention.start, at);
    };
    listen('keydown', onErase, { capture: true });
    listen('beforeinput', onErase);
    listen('input', paint);
    mirror ||= createMirror(textarea);
    listen('scroll', () => mirror?.scrolled(), { passive: true });
    // A pane resize or a composer growth moves the characters without any text
    // change: the pills follow the box, never a stale measurement.
    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(paint);
      try {
        observer.observe(textarea);
      } catch {}
    }
    renderChips();
    paint();
    return {
      update(catalog = null) {
        if (commands !== catalog) {
          commands = catalog;
          paint();
        }
        for (const button of wrap.querySelectorAll('button')) button.disabled = textarea.disabled;
      },
      destroy() {
        listeners.abort();
        observer?.disconnect();
        mirror?.destroy();
        mirror = null;
        wrap.remove();
      },
      root: wrap,
    };
  }

  return {
    composerText,
    setComposerText,
    selectComposerCommand,
    insertReference,
    leadingCommand,
    setLeadingCommand,
    createChip,
  };
}

const defaultScope = createComposerScope(() =>
  typeof document === 'undefined' ? null : document.getElementById('composer'),
);

export const composerText = () => defaultScope.composerText();
export const setComposerText = (text) => defaultScope.setComposerText(text);
export const selectComposerCommand = (value, word) => defaultScope.selectComposerCommand(value, word);
export const leadingCommand = () => defaultScope.leadingCommand();
export const setLeadingCommand = (name) => defaultScope.setLeadingCommand(name);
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
